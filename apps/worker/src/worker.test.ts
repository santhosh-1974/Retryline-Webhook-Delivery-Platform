import http from 'node:http';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createPool, pingDb, seedDevFixtures } from '@retryline/db';
import {
  SqsDeliveryQueue,
  createSqsClient,
  encryptSecret,
  ensureDeliveryQueue,
  generateEndpointSecret,
  parseEncryptionKey,
  verifyWebhookSignature,
} from '@retryline/shared';
import { createIngestionApp } from '../../ingestion-api/src/app.js';
import { recoverExpiredLeases, runSchedulerTick } from '../../scheduler/src/scheduler.js';
import { createTestReceiverApp } from '../../test-receiver/src/app.js';
import { pollWorkerOnce, processDeliveryMessage } from './worker.js';

describe('Phase 2 reliability: SQS pipeline, crash recovery, retries, 410, and 429', () => {
  if (process.env.DATABASE_URL_MIGRATOR && process.env.SQS_ENDPOINT) {
    it('delivers end-to-end via ElasticMQ SQS and handles crashes, stale leases, retries, 429, and 410', async () => {
      const migratorPool = createPool(process.env.DATABASE_URL_MIGRATOR!, 4);
      const ingestionPool = createPool(
        process.env.DATABASE_URL_INGESTION ?? process.env.DATABASE_URL_MIGRATOR!,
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
      const queueUrl = await ensureDeliveryQueue(sqsClient, `retryline-test-${Date.now()}`);
      const queue = new SqsDeliveryQueue(sqsClient, queueUrl);

      const receiverApp = createTestReceiverApp();
      const receiverServer = http.createServer(receiverApp);
      await new Promise<void>((resolve) => receiverServer.listen(0, '127.0.0.1', resolve));
      const addr = receiverServer.address() as { port: number };
      const endpointUrl = `http://127.0.0.1:${addr.port}/webhook`;

      let userId = '';
      try {
        const seeded = await seedDevFixtures(migratorPool, {
          email: `phase2-${Date.now()}@retryline.local`,
          applicationName: `phase2-app-${Date.now()}`,
          endpointUrl,
        });
        userId = seeded.userId;
        const encryptionKey = parseEncryptionKey(seeded.encryptionKeyHex);
        const workerOpts = { encryptionKey, allowInsecureTargets: true };

        const ingestionApp = createIngestionApp({
          pool: ingestionPool,
          checkReady: () => pingDb(ingestionPool),
        });

        // 1. Happy path end-to-end via SQS + signed delivery verification
        const accept1 = await request(ingestionApp)
          .post('/v1/events')
          .set('authorization', `Bearer ${seeded.rawApiKey}`)
          .set('idempotency-key', `p2-ok-${Date.now()}`)
          .send({ type: 'order.paid', data: { id: '1' } });
        expect(accept1.status).toBe(202);

        const tick1 = await runSchedulerTick(schedulerPool, queue);
        expect(tick1.enqueued).toBe(1);

        const processed1 = await pollWorkerOnce(workerPool, queue, {
          ...workerOpts,
          waitTimeSeconds: 1,
        });
        expect(processed1).toHaveLength(1);
        expect(processed1[0]?.outcome).toBe('succeeded');

        const reqs1 = await request(receiverApp).get('/_requests');
        expect(reqs1.body.requests).toHaveLength(1);
        expect(
          verifyWebhookSignature({
            headers: reqs1.body.requests[0].headers,
            rawBody: reqs1.body.requests[0].rawBody,
            secrets: [seeded.signingSecret],
          }),
        ).toBe(true);

        // 1b. Dual-signature during 24h secret rotation
        await request(receiverApp).post('/_reset');
        const rotatedSecret = generateEndpointSecret();
        await migratorPool.query(
          `update endpoints
           set previous_secret_encrypted = secret_encrypted,
               previous_secret_expires_at = now() + interval '24 hours',
               secret_encrypted = $2
           where id = $1`,
          [seeded.endpointId, encryptSecret(rotatedSecret, encryptionKey)],
        );
        const acceptRot = await request(ingestionApp)
          .post('/v1/events')
          .set('authorization', `Bearer ${seeded.rawApiKey}`)
          .set('idempotency-key', `p3-rot-${Date.now()}`)
          .send({ type: 'order.paid', data: { id: 'rot' } });
        expect(acceptRot.status).toBe(202);
        await runSchedulerTick(schedulerPool, queue);
        const rotBatch = await pollWorkerOnce(workerPool, queue, {
          ...workerOpts,
          waitTimeSeconds: 1,
        });
        expect(rotBatch[0]?.outcome).toBe('succeeded');
        const rotReqs = await request(receiverApp).get('/_requests');
        const rotSigHeader = rotReqs.body.requests[0].headers['webhook-signature'] as string;
        expect(rotSigHeader.split(' ')).toHaveLength(2);
        expect(
          verifyWebhookSignature({
            headers: rotReqs.body.requests[0].headers,
            rawBody: rotReqs.body.requests[0].rawBody,
            secrets: [seeded.signingSecret],
          }),
        ).toBe(true);
        expect(
          verifyWebhookSignature({
            headers: rotReqs.body.requests[0].headers,
            rawBody: rotReqs.body.requests[0].rawBody,
            secrets: [rotatedSecret],
          }),
        ).toBe(true);

        // 2. Worker crash after HTTP send and before commit + stale lease rejection
        await request(receiverApp).post('/_reset');
        const accept2 = await request(ingestionApp)
          .post('/v1/events')
          .set('authorization', `Bearer ${seeded.rawApiKey}`)
          .set('idempotency-key', `p2-crash-${Date.now()}`)
          .send({ type: 'order.paid', data: { id: '2' } });
        const evt2Id = accept2.body.id as string;

        const del2Res = await migratorPool.query<{ id: string }>(
          'select id from deliveries where event_id = $1',
          [evt2Id],
        );
        const del2Id = del2Res.rows[0]!.id;

        await runSchedulerTick(schedulerPool, queue);
        const msgs2 = await queue.receiveDeliveries(1, 1);
        expect(msgs2).toHaveLength(1);

        // Simulate worker crashing right after sending HTTP request
        await expect(
          processDeliveryMessage(workerPool, msgs2[0]!.payload, {
            ...workerOpts,
            simulateCrashBeforeCommit: true,
          }),
        ).rejects.toThrow(/Simulated worker crash/);
        await queue.deleteDelivery(msgs2[0]!.receiptHandle);

        // Lease expires -> scheduler marks unfinished attempt 'unknown' and returns delivery to pending
        await migratorPool.query(
          `update deliveries set lease_expires_at = now() - interval '1 second' where id = $1`,
          [del2Id],
        );
        const recovered = await recoverExpiredLeases(schedulerPool);
        expect(recovered).toBe(1);

        const unknownAttempt = await migratorPool.query<{ result: string; error_code: string }>(
          `select result, error_code from delivery_attempts where delivery_id = $1`,
          [del2Id],
        );
        expect(unknownAttempt.rows[0]?.result).toBe('unknown');
        expect(unknownAttempt.rows[0]?.error_code).toBe('LEASE_EXPIRED');

        // Re-claim with new lease_token=2
        await runSchedulerTick(schedulerPool, queue);

        // Stale result from old leaseToken=1 is rejected cleanly
        const staleRes = await processDeliveryMessage(
          workerPool,
          {
            deliveryId: del2Id,
            leaseToken: '1',
          },
          workerOpts,
        );
        expect(staleRes.outcome).toBe('stale_ignored');

        // Drain and deliver del2Id (leaseToken=2) before testing in-flight stale_result_rejected
        const del2Processed = await pollWorkerOnce(workerPool, queue, {
          ...workerOpts,
          waitTimeSeconds: 1,
        });
        expect(del2Processed).toHaveLength(1);
        expect(del2Processed[0]?.deliveryId).toBe(del2Id);
        expect(del2Processed[0]?.outcome).toBe('succeeded');

        // Also test stale_result_rejected when lease expires while worker is executing HTTP send
        const acceptSlow = await request(ingestionApp)
          .post('/v1/events')
          .set('authorization', `Bearer ${seeded.rawApiKey}`)
          .set('idempotency-key', `p2-stale-inflight-${Date.now()}`)
          .send({ type: 'order.paid', data: { id: '2-slow' } });
        const delSlowRes = await migratorPool.query<{ id: string }>(
          'select id from deliveries where event_id = $1',
          [acceptSlow.body.id],
        );
        const delSlowId = delSlowRes.rows[0]!.id;

        await runSchedulerTick(schedulerPool, queue);
        const slowMsgs = await queue.receiveDeliveries(1, 1);
        expect(slowMsgs).toHaveLength(1);
        expect(slowMsgs[0]?.payload.deliveryId).toBe(delSlowId);

        await request(receiverApp)
          .post('/_control')
          .send(JSON.stringify({ statusCode: 200, delayMs: 600, responseBody: '{"ok":true}' }));

        const slowWorkerPromise = processDeliveryMessage(
          workerPool,
          slowMsgs[0]!.payload,
          workerOpts,
        );
        for (let i = 0; i < 40; i++) {
          const st = await migratorPool.query<{ status: string }>(
            'select status from deliveries where id = $1',
            [delSlowId],
          );
          if (st.rows[0]?.status === 'delivering') break;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        await migratorPool.query(
          `update deliveries set lease_expires_at = now() - interval '1 second' where id = $1`,
          [delSlowId],
        );
        await recoverExpiredLeases(schedulerPool);
        await runSchedulerTick(schedulerPool, queue);

        const slowWorkerResult = await slowWorkerPromise;
        expect(slowWorkerResult.outcome).toBe('stale_result_rejected');
        await queue.deleteDelivery(slowMsgs[0]!.receiptHandle);

        await request(receiverApp).post('/_reset');
        for (let i = 0; i < 5; i++) {
          const batch = await pollWorkerOnce(workerPool, queue, {
            ...workerOpts,
            waitTimeSeconds: 1,
          });
          if (batch.some((b) => b.deliveryId === delSlowId && b.outcome === 'succeeded')) break;
        }
        const del2Final = await migratorPool.query<{ status: string }>(
          'select status from deliveries where id = $1',
          [del2Id],
        );
        const delSlowFinal = await migratorPool.query<{ status: string }>(
          'select status from deliveries where id = $1',
          [delSlowId],
        );
        expect(del2Final.rows[0]?.status).toBe('succeeded');
        expect(delSlowFinal.rows[0]?.status).toBe('succeeded');

        // 3. Failure retries -> 429 Retry-After -> 8th failure becomes dead
        await request(receiverApp)
          .post('/_control')
          .send(
            JSON.stringify({
              statusCode: 429,
              responseBody: 'rate limited',
              headers: { 'retry-after': '120', 'content-type': 'text/plain' },
            }),
          );

        const accept3 = await request(ingestionApp)
          .post('/v1/events')
          .set('authorization', `Bearer ${seeded.rawApiKey}`)
          .set('idempotency-key', `p2-retry-${Date.now()}`)
          .send({ type: 'order.failed', data: { id: '3' } });
        const del3Res = await migratorPool.query<{ id: string }>(
          'select id from deliveries where event_id = $1',
          [accept3.body.id],
        );
        const del3Id = del3Res.rows[0]!.id;

        await runSchedulerTick(schedulerPool, queue);
        const retryBatch = await pollWorkerOnce(workerPool, queue, {
          ...workerOpts,
          waitTimeSeconds: 1,
        });
        expect(retryBatch[0]?.outcome).toBe('retrying');
        expect(retryBatch[0]?.statusCode).toBe(429);

        const del3State = await migratorPool.query<{
          status: string;
          attempt_count: number;
          ms_until_next: number;
        }>(
          `select status, attempt_count,
                  (extract(epoch from (next_attempt_at - now())) * 1000)::float8 as ms_until_next
           from deliveries where id = $1`,
          [del3Id],
        );
        expect(del3State.rows[0]?.status).toBe('pending');
        expect(del3State.rows[0]?.attempt_count).toBe(1);
        expect(del3State.rows[0]?.ms_until_next).toBeGreaterThan(60_000);

        // Fast-forward to attempt 7 (next failure = attempt 8 -> dead)
        await migratorPool.query(
          `update deliveries set attempt_count = 7, next_attempt_at = now() - interval '1 second' where id = $1`,
          [del3Id],
        );
        await request(receiverApp)
          .post('/_control')
          .send(
            JSON.stringify({
              statusCode: 503,
              responseBody: 'unavailable',
              headers: { 'content-type': 'text/plain' },
            }),
          );
        await runSchedulerTick(schedulerPool, queue);
        const deadBatch = await pollWorkerOnce(workerPool, queue, {
          ...workerOpts,
          waitTimeSeconds: 1,
        });
        expect(deadBatch[0]?.outcome).toBe('dead');

        // 4. 410 Gone disables endpoint and marks pending deliveries dead
        const accept4 = await request(ingestionApp)
          .post('/v1/events')
          .set('authorization', `Bearer ${seeded.rawApiKey}`)
          .set('idempotency-key', `p2-410-a-${Date.now()}`)
          .send({ type: 'order.paid', data: { id: '4a' } });
        const accept5 = await request(ingestionApp)
          .post('/v1/events')
          .set('authorization', `Bearer ${seeded.rawApiKey}`)
          .set('idempotency-key', `p2-410-b-${Date.now()}`)
          .send({ type: 'order.paid', data: { id: '4b' } });

        // Delay accept5 so it stays pending while accept4 gets 410
        await migratorPool.query(
          `update deliveries set next_attempt_at = now() + interval '1 hour' where event_id = $1`,
          [accept5.body.id],
        );
        await request(receiverApp)
          .post('/_control')
          .send(
            JSON.stringify({
              statusCode: 410,
              responseBody: 'gone',
              headers: { 'content-type': 'text/plain' },
            }),
          );

        await runSchedulerTick(schedulerPool, queue);
        const goneBatch = await pollWorkerOnce(workerPool, queue, {
          ...workerOpts,
          waitTimeSeconds: 1,
        });
        expect(goneBatch[0]?.outcome).toBe('dead');
        expect(goneBatch[0]?.statusCode).toBe(410);

        const epState = await migratorPool.query<{ status: string }>(
          'select status from endpoints where id = $1',
          [seeded.endpointId],
        );
        expect(epState.rows[0]?.status).toBe('disabled');

        const pendingCheck = await migratorPool.query<{ status: string }>(
          'select status from deliveries where event_id in ($1, $2)',
          [accept4.body.id, accept5.body.id],
        );
        expect(pendingCheck.rows.map((r) => r.status)).toEqual(['dead', 'dead']);

        // 5. SSRF defence blocks private DNS IP at send time when allowInsecureTargets is false
        await migratorPool.query(
          `update endpoints set status = 'active', url = 'https://evil.example.com/webhook' where id = $1`,
          [seeded.endpointId],
        );
        const acceptSsrf = await request(ingestionApp)
          .post('/v1/events')
          .set('authorization', `Bearer ${seeded.rawApiKey}`)
          .set('idempotency-key', `p3-ssrf-${Date.now()}`)
          .send({ type: 'order.paid', data: { id: 'ssrf' } });
        await runSchedulerTick(schedulerPool, queue);
        const ssrfBatch = await pollWorkerOnce(workerPool, queue, {
          encryptionKey,
          allowInsecureTargets: false,
          lookupFn: async () => [{ address: '169.254.169.254', family: 4 }],
          waitTimeSeconds: 1,
        });
        expect(ssrfBatch[0]?.outcome).toBe('retrying');
        const ssrfAttempt = await migratorPool.query<{ error_code: string }>(
          `select da.error_code
           from delivery_attempts da
           join deliveries d on d.id = da.delivery_id
           where d.event_id = $1`,
          [acceptSsrf.body.id],
        );
        expect(ssrfAttempt.rows[0]?.error_code).toBe('SSRF_BLOCKED');
      } finally {
        if (userId) {
          await migratorPool.query('delete from users where id = $1', [userId]);
        }
        await new Promise<void>((resolve) => receiverServer.close(() => resolve()));
        await Promise.all([
          migratorPool.end(),
          ingestionPool.end(),
          schedulerPool.end(),
          workerPool.end(),
        ]);
      }
    }, 30_000);
  } else {
    it('exports SQS worker functions', () => {
      expect(typeof processDeliveryMessage).toBe('function');
      expect(typeof pollWorkerOnce).toBe('function');
    });
  }
});
