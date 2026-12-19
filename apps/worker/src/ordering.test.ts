import crypto from 'node:crypto';
import http from 'node:http';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createPool, pingDb } from '@retryline/db';
import {
  SqsDeliveryQueue,
  createSqsClient,
  ensureDeliveryQueue,
  parseEncryptionKey,
} from '@retryline/shared';
import { createIngestionApp } from '../../ingestion-api/src/app.js';
import { createManagementApp } from '../../management-api/src/app.js';
import { isHeadOfOrderingStream, runSchedulerTick } from '../../scheduler/src/scheduler.js';
import { createTestReceiverApp } from '../../test-receiver/src/app.js';
import { pollWorkerOnce } from './worker.js';

describe('Phase 8 per-key ordering', () => {
  it('allows unordered or head-of-stream deliveries and blocks behind unfinished prior sequences', () => {
    expect(isHeadOfOrderingStream(null, null, ['pending'])).toBe(true);
    expect(isHeadOfOrderingStream('order-1', 1, [])).toBe(true);
    expect(isHeadOfOrderingStream('order-1', 3, ['succeeded', 'skipped'])).toBe(true);
    expect(isHeadOfOrderingStream('order-1', 2, ['pending'])).toBe(false);
    expect(isHeadOfOrderingStream('order-1', 2, ['queued'])).toBe(false);
    expect(isHeadOfOrderingStream('order-1', 2, ['delivering'])).toBe(false);
    expect(isHeadOfOrderingStream('order-1', 2, ['dead'])).toBe(false);
  });

  if (process.env.DATABASE_URL_MIGRATOR && process.env.SQS_ENDPOINT) {
    it('enforces strict sequence per (endpoint, orderingKey), unblocks via replay and skip, and blocks replay of succeeded ordered deliveries', async () => {
      const migratorPool = createPool(process.env.DATABASE_URL_MIGRATOR!, 4);
      const ingestionPool = createPool(
        process.env.DATABASE_URL_INGESTION ?? process.env.DATABASE_URL_MIGRATOR!,
        4,
      );
      const managementPool = createPool(
        process.env.DATABASE_URL_MANAGEMENT ?? process.env.DATABASE_URL_MIGRATOR!,
        4,
      );
      const schedulerPool = createPool(
        process.env.DATABASE_URL_SCHEDULER ?? process.env.DATABASE_URL_MIGRATOR!,
        4,
      );
      const workerPool = createPool(
        process.env.DATABASE_URL_WORKER ?? process.env.DATABASE_URL_MIGRATOR!,
        4,
      );

      const sqsClient = createSqsClient({
        region: process.env.SQS_REGION ?? 'ap-south-1',
        endpoint: process.env.SQS_ENDPOINT,
      });
      const queueUrl = await ensureDeliveryQueue(sqsClient, `retryline-ordering-${Date.now()}`);
      const queue = new SqsDeliveryQueue(sqsClient, queueUrl);

      const encryptionKey = parseEncryptionKey(crypto.randomBytes(32).toString('hex'));

      const receiverApp = createTestReceiverApp();
      const receiverServer = http.createServer(receiverApp);
      await new Promise<void>((resolve) => receiverServer.listen(0, '127.0.0.1', resolve));
      const addr = receiverServer.address() as { port: number };
      const endpointUrl = `http://127.0.0.1:${addr.port}/webhook`;

      let userId = '';
      try {
        const managementApp = createManagementApp({
          pool: managementPool,
          cookieSecure: false,
          encryptionKey,
          allowInsecureTargets: true,
          checkReady: () => pingDb(managementPool),
        });
        const ingestionApp = createIngestionApp({
          pool: ingestionPool,
          checkReady: () => pingDb(ingestionPool),
        });
        const workerOpts = {
          encryptionKey,
          allowInsecureTargets: true,
          waitTimeSeconds: 1,
        };

        const agent = request.agent(managementApp);
        const signupRes = await agent
          .post('/api/auth/signup')
          .send({ email: `ord-${Date.now()}@retryline.local`, password: 'OrderingPassword123!' });
        expect(signupRes.status).toBe(201);
        userId = signupRes.body.user.id as string;

        const appRes = await agent.post('/api/apps').send({ name: 'Ordering App' });
        expect(appRes.status).toBe(201);
        const appId = appRes.body.id as string;

        const keyRes = await agent.post(`/api/apps/${appId}/keys`).send({ name: 'Ordering Key' });
        expect(keyRes.status).toBe(201);
        const rawApiKey = keyRes.body.rawKey as string;

        const epRes = await agent
          .post(`/api/apps/${appId}/endpoints`)
          .send({ url: endpointUrl, eventTypes: [] });
        expect(epRes.status).toBe(201);

        // 1. Send 3 ordered events on 'order-1' and 1 on 'order-2'
        const ingest = (key: string, step: number, ik: string) =>
          request(ingestionApp)
            .post('/v1/events')
            .set('authorization', `Bearer ${rawApiKey}`)
            .set('idempotency-key', ik)
            .send({ type: 'order.updated', data: { key, step }, orderingKey: key });

        const e1 = await ingest('order-1', 1, `ord1-1-${Date.now()}`);
        const e2 = await ingest('order-1', 2, `ord1-2-${Date.now()}`);
        const e3 = await ingest('order-1', 3, `ord1-3-${Date.now()}`);
        const eOther = await ingest('order-2', 1, `ord2-1-${Date.now()}`);
        expect(e1.status).toBe(202);
        expect(e2.status).toBe(202);
        expect(e3.status).toBe(202);
        expect(eOther.status).toBe(202);

        // First tick claims ONLY head of 'order-1' (e1) and head of 'order-2' (eOther)
        const tick1 = await runSchedulerTick(schedulerPool, queue);
        expect(tick1.claimed).toBe(2);

        const statusesAfterTick1 = await migratorPool.query<{
          event_id: string;
          status: string;
          seq: number;
        }>(
          'select event_id, status, seq from deliveries where application_id = $1 order by seq asc',
          [appId],
        );
        const byEvent1 = new Map(statusesAfterTick1.rows.map((r) => [r.event_id, r]));
        expect(byEvent1.get(e1.body.id)?.status).toBe('queued');
        expect(byEvent1.get(eOther.body.id)?.status).toBe('queued');
        expect(byEvent1.get(e2.body.id)?.status).toBe('pending');
        expect(byEvent1.get(e3.body.id)?.status).toBe('pending');

        await pollWorkerOnce(workerPool, queue, workerOpts);
        await runSchedulerTick(schedulerPool, queue);
        await pollWorkerOnce(workerPool, queue, workerOpts);
        await runSchedulerTick(schedulerPool, queue);
        await pollWorkerOnce(workerPool, queue, workerOpts);

        const reqsRes = await request(receiverApp).get('/_requests');
        const receivedSteps = (
          reqsRes.body.requests as Array<{ body: { data: { key: string; step: number } } }>
        )
          .filter((r) => r.body.data.key === 'order-1')
          .map((r) => r.body.data.step);
        expect(receivedSteps).toEqual([1, 2, 3]);

        // 2. Replay of a succeeded ordered delivery must be rejected with 409
        const del1Row = await migratorPool.query<{ id: string }>(
          'select id from deliveries where event_id = $1',
          [e1.body.id],
        );
        const replaySucceededRes = await agent.post(
          `/api/apps/${appId}/deliveries/${del1Row.rows[0]!.id}/replay`,
        );
        expect(replaySucceededRes.status).toBe(409);

        // 3. Dead delivery blocks later items in the same orderingKey, but another orderingKey proceeds
        await request(receiverApp)
          .post('/_control')
          .send(JSON.stringify({ statusCode: 503, responseBody: 'down', headers: {} }));

        const b1 = await ingest('order-1', 4, `ord1-4-${Date.now()}`);
        const b2 = await ingest('order-1', 5, `ord1-5-${Date.now()}`);
        await migratorPool.query('update deliveries set attempt_count = 7 where event_id = $1', [
          b1.body.id,
        ]);
        await runSchedulerTick(schedulerPool, queue);
        await pollWorkerOnce(workerPool, queue, workerOpts);

        const b1Del = await migratorPool.query<{ id: string; status: string }>(
          'select id, status from deliveries where event_id = $1',
          [b1.body.id],
        );
        expect(b1Del.rows[0]?.status).toBe('dead');

        // Different orderingKey still delivers while 'order-1' is blocked behind dead b1
        await request(receiverApp).post('/_reset');
        const c1 = await ingest('order-3', 1, `ord3-1-${Date.now()}`);
        const blockedCheckTick = await runSchedulerTick(schedulerPool, queue);
        expect(blockedCheckTick.claimed).toBe(1);
        await pollWorkerOnce(workerPool, queue, workerOpts);

        const statusesWhileBlocked = await migratorPool.query<{ event_id: string; status: string }>(
          'select event_id, status from deliveries where event_id in ($1, $2)',
          [b2.body.id, c1.body.id],
        );
        const mapBlocked = new Map(statusesWhileBlocked.rows.map((r) => [r.event_id, r.status]));
        expect(mapBlocked.get(c1.body.id)).toBe('succeeded');
        expect(mapBlocked.get(b2.body.id)).toBe('pending');

        // Replay dead b1 -> delivers b1 -> unblocks and delivers b2
        const replayDeadRes = await agent.post(
          `/api/apps/${appId}/deliveries/${b1Del.rows[0]!.id}/replay`,
        );
        expect(replayDeadRes.status).toBe(200);

        await runSchedulerTick(schedulerPool, queue);
        await pollWorkerOnce(workerPool, queue, workerOpts);
        await runSchedulerTick(schedulerPool, queue);
        await pollWorkerOnce(workerPool, queue, workerOpts);

        const afterReplayStatuses = await migratorPool.query<{ event_id: string; status: string }>(
          'select event_id, status from deliveries where event_id in ($1, $2)',
          [b1.body.id, b2.body.id],
        );
        expect(afterReplayStatuses.rows.map((r) => r.status)).toEqual(['succeeded', 'succeeded']);

        // 4. Skip dead ordered delivery -> immediately unblocks subsequent item
        await request(receiverApp)
          .post('/_control')
          .send(JSON.stringify({ statusCode: 503, responseBody: 'down', headers: {} }));

        const s1 = await ingest('order-4', 1, `ord4-1-${Date.now()}`);
        const s2 = await ingest('order-4', 2, `ord4-2-${Date.now()}`);
        await migratorPool.query('update deliveries set attempt_count = 7 where event_id = $1', [
          s1.body.id,
        ]);
        await runSchedulerTick(schedulerPool, queue);
        await pollWorkerOnce(workerPool, queue, workerOpts);

        const s1Del = await migratorPool.query<{ id: string; status: string }>(
          'select id, status from deliveries where event_id = $1',
          [s1.body.id],
        );
        expect(s1Del.rows[0]?.status).toBe('dead');

        // While s1 is dead, s2 cannot be claimed
        const pausedTick = await runSchedulerTick(schedulerPool, queue);
        expect(pausedTick.claimed).toBe(0);

        await request(receiverApp).post('/_reset');
        const skipRes = await agent.post(`/api/apps/${appId}/deliveries/${s1Del.rows[0]!.id}/skip`);
        expect(skipRes.status).toBe(200);
        expect(skipRes.body.status).toBe('skipped');

        await runSchedulerTick(schedulerPool, queue);
        await pollWorkerOnce(workerPool, queue, workerOpts);

        const s2Status = await migratorPool.query<{ status: string }>(
          'select status from deliveries where event_id = $1',
          [s2.body.id],
        );
        expect(s2Status.rows[0]?.status).toBe('succeeded');
      } finally {
        if (userId) {
          await migratorPool.query('delete from users where id = $1', [userId]);
        }
        await new Promise<void>((resolve) => receiverServer.close(() => resolve()));
        await Promise.all([
          migratorPool.end(),
          ingestionPool.end(),
          managementPool.end(),
          schedulerPool.end(),
          workerPool.end(),
        ]);
      }
    }, 30_000);
  }
});
