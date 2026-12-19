import http from 'node:http';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createPool, pingDb, seedDevFixtures } from '@retryline/db';
import {
  SqsDeliveryQueue,
  createSqsClient,
  ensureDeliveryQueue,
  parseEncryptionKey,
} from '@retryline/shared';
import { createIngestionApp } from '../../ingestion-api/src/app.js';
import { recoverExpiredLeases, runSchedulerTick } from '../../scheduler/src/scheduler.js';
import { createTestReceiverApp } from '../../test-receiver/src/app.js';
import { computeBreakerTransition, pollWorkerOnce } from './worker.js';

describe('Phase 6 circuit breaker', () => {
  it('computes open, half_open probe doubling, 429 non-doubling, and current_limit ramp transitions', () => {
    let state = {
      breakerState: 'closed' as const,
      consecutiveFailures: 0,
      cooldownSeconds: 30,
      currentLimit: 5,
    };
    // 429 does not increment consecutiveFailures
    expect(computeBreakerTransition(state, 429).consecutiveFailures).toBe(0);

    // 5 consecutive 503 failures open for 30 s
    for (let i = 0; i < 4; i++) {
      const next = computeBreakerTransition(state, 503);
      expect(next.breakerState).toBe('closed');
      state = { ...next, breakerState: 'closed' };
    }
    const opened = computeBreakerTransition(state, 503);
    expect(opened).toEqual({
      breakerState: 'open',
      consecutiveFailures: 5,
      cooldownSeconds: 30,
      openSeconds: 30,
      currentLimit: 1,
    });

    // Half-open probe failure doubles cooldown up to 600 s
    const failedProbe = computeBreakerTransition(
      { breakerState: 'half_open', consecutiveFailures: 5, cooldownSeconds: 400, currentLimit: 1 },
      500,
    );
    expect(failedProbe.cooldownSeconds).toBe(600);
    expect(failedProbe.breakerState).toBe('open');

    // Half-open 429 reopens without doubling
    const throttledProbe = computeBreakerTransition(
      { breakerState: 'half_open', consecutiveFailures: 5, cooldownSeconds: 60, currentLimit: 1 },
      429,
    );
    expect(throttledProbe).toMatchObject({
      breakerState: 'open',
      cooldownSeconds: 60,
      openSeconds: 60,
    });

    // Half-open success closes with currentLimit=1, then doubles 1->2->4->5
    const closed = computeBreakerTransition(
      { breakerState: 'half_open', consecutiveFailures: 5, cooldownSeconds: 120, currentLimit: 1 },
      200,
    );
    expect(closed).toEqual({
      breakerState: 'closed',
      consecutiveFailures: 0,
      cooldownSeconds: 30,
      openSeconds: null,
      currentLimit: 1,
    });
    expect(computeBreakerTransition(closed, 200).currentLimit).toBe(2);
    expect(computeBreakerTransition({ ...closed, currentLimit: 2 }, 200).currentLimit).toBe(4);
    expect(computeBreakerTransition({ ...closed, currentLimit: 4 }, 200).currentLimit).toBe(5);
  });

  if (process.env.DATABASE_URL_MIGRATOR && process.env.SQS_ENDPOINT) {
    it('opens after 5 consecutive failures, skips open waits, probes half-open, handles 429 and expired probes, and ramps current_limit on recovery', async () => {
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
      const queueUrl = await ensureDeliveryQueue(sqsClient, `retryline-breaker-${Date.now()}`);
      const queue = new SqsDeliveryQueue(sqsClient, queueUrl);

      const receiverApp = createTestReceiverApp();
      const receiverServer = http.createServer(receiverApp);
      await new Promise<void>((resolve) => receiverServer.listen(0, '127.0.0.1', resolve));
      const addr = receiverServer.address() as { port: number };
      const endpointUrl = `http://127.0.0.1:${addr.port}/webhook`;

      let userId = '';
      try {
        const seeded = await seedDevFixtures(migratorPool, {
          email: `breaker-${Date.now()}@retryline.local`,
          applicationName: `breaker-app-${Date.now()}`,
          endpointUrl,
        });
        userId = seeded.userId;
        const workerOpts = {
          encryptionKey: parseEncryptionKey(seeded.encryptionKeyHex),
          allowInsecureTargets: true,
          waitTimeSeconds: 1,
        };

        const ingestionApp = createIngestionApp({
          pool: ingestionPool,
          checkReady: () => pingDb(ingestionPool),
        });

        await request(receiverApp)
          .post('/_control')
          .send(
            JSON.stringify({
              statusCode: 503,
              responseBody: 'down',
              headers: { 'content-type': 'text/plain' },
            }),
          );

        // 1. 429 alone does not open the breaker
        await request(receiverApp)
          .post('/_control')
          .send(
            JSON.stringify({
              statusCode: 429,
              responseBody: 'slow down',
              headers: { 'retry-after': '1', 'content-type': 'text/plain' },
            }),
          );
        const ev429 = await request(ingestionApp)
          .post('/v1/events')
          .set('authorization', `Bearer ${seeded.rawApiKey}`)
          .set('idempotency-key', `brk-429-${Date.now()}`)
          .send({ type: 'order.paid', data: { id: '429' } });
        expect(ev429.status).toBe(202);
        await runSchedulerTick(schedulerPool, queue);
        await pollWorkerOnce(workerPool, queue, workerOpts);

        const epAfter429 = await migratorPool.query<{
          breaker_state: string;
          consecutive_failures: number;
        }>('select breaker_state, consecutive_failures from endpoints where id = $1', [
          seeded.endpointId,
        ]);
        expect(epAfter429.rows[0]).toEqual({ breaker_state: 'closed', consecutive_failures: 0 });
        await migratorPool.query('delete from events where id = $1', [ev429.body.id]);

        // 2. 5 consecutive 503 failures open breaker for 30 s
        await request(receiverApp)
          .post('/_control')
          .send(
            JSON.stringify({
              statusCode: 503,
              responseBody: 'down',
              headers: { 'content-type': 'text/plain' },
            }),
          );

        for (let i = 0; i < 5; i++) {
          const ev = await request(ingestionApp)
            .post('/v1/events')
            .set('authorization', `Bearer ${seeded.rawApiKey}`)
            .set('idempotency-key', `brk-fail-${i}-${Date.now()}`)
            .send({ type: 'order.paid', data: { i } });
          expect(ev.status).toBe(202);
          await runSchedulerTick(schedulerPool, queue);
          await pollWorkerOnce(workerPool, queue, workerOpts);
        }

        const epOpen = await migratorPool.query<{
          breaker_state: string;
          cooldown_seconds: number;
          current_limit: number;
        }>('select breaker_state, cooldown_seconds, current_limit from endpoints where id = $1', [
          seeded.endpointId,
        ]);
        expect(epOpen.rows[0]).toEqual({
          breaker_state: 'open',
          cooldown_seconds: 30,
          current_limit: 1,
        });

        // 3. While open, waiting uses no attempts and scheduler claims 0 deliveries
        const evWaiting = await request(ingestionApp)
          .post('/v1/events')
          .set('authorization', `Bearer ${seeded.rawApiKey}`)
          .set('idempotency-key', `brk-wait-${Date.now()}`)
          .send({ type: 'order.paid', data: { wait: true } });
        const evWaiting2 = await request(ingestionApp)
          .post('/v1/events')
          .set('authorization', `Bearer ${seeded.rawApiKey}`)
          .set('idempotency-key', `brk-wait2-${Date.now()}`)
          .send({ type: 'order.paid', data: { wait: 2 } });

        const openTick = await runSchedulerTick(schedulerPool, queue);
        expect(openTick.claimed).toBe(0);

        const waitingAttempts = await migratorPool.query<{ attempt_count: number }>(
          'select attempt_count from deliveries where event_id in ($1, $2)',
          [evWaiting.body.id, evWaiting2.body.id],
        );
        expect(waitingAttempts.rows.map((r) => r.attempt_count)).toEqual([0, 0]);

        // 4. When open_until elapses, half-open allows exactly 1 probe
        await migratorPool.query(
          `update endpoints set open_until = now() - interval '1 second' where id = $1`,
          [seeded.endpointId],
        );
        const probeTick = await runSchedulerTick(schedulerPool, queue);
        expect(probeTick.claimed).toBe(1);

        const epHalfOpen = await migratorPool.query<{ breaker_state: string }>(
          'select breaker_state from endpoints where id = $1',
          [seeded.endpointId],
        );
        expect(epHalfOpen.rows[0]?.breaker_state).toBe('half_open');

        // Expired half-open probe leaves breaker half_open
        await migratorPool.query(
          `update deliveries set lease_expires_at = now() - interval '1 second' where endpoint_id = $1 and status = 'queued'`,
          [seeded.endpointId],
        );
        await recoverExpiredLeases(schedulerPool);
        const epStillHalfOpen = await migratorPool.query<{ breaker_state: string }>(
          'select breaker_state from endpoints where id = $1',
          [seeded.endpointId],
        );
        expect(epStillHalfOpen.rows[0]?.breaker_state).toBe('half_open');
        // Drain stale message before sending next probe
        const staleMsgs = await queue.receiveDeliveries(10, 1);
        for (const m of staleMsgs) await queue.deleteDelivery(m.receiptHandle);

        // Failed probe doubles cooldown (30 -> 60) and reopens
        await runSchedulerTick(schedulerPool, queue);
        await pollWorkerOnce(workerPool, queue, workerOpts);
        const epDoubled = await migratorPool.query<{
          breaker_state: string;
          cooldown_seconds: number;
        }>('select breaker_state, cooldown_seconds from endpoints where id = $1', [
          seeded.endpointId,
        ]);
        expect(epDoubled.rows[0]).toEqual({ breaker_state: 'open', cooldown_seconds: 60 });

        // 429 on probe reopens without doubling (stays 60)
        await migratorPool.query(
          `update endpoints set open_until = now() - interval '1 second' where id = $1`,
          [seeded.endpointId],
        );
        await migratorPool.query(
          `update deliveries set next_attempt_at = now() - interval '1 second' where endpoint_id = $1 and status = 'pending'`,
          [seeded.endpointId],
        );
        await request(receiverApp)
          .post('/_control')
          .send(
            JSON.stringify({
              statusCode: 429,
              responseBody: 'rate limited',
              headers: { 'retry-after': '1', 'content-type': 'text/plain' },
            }),
          );
        await runSchedulerTick(schedulerPool, queue);
        await pollWorkerOnce(workerPool, queue, workerOpts);
        const epAfter429Probe = await migratorPool.query<{
          breaker_state: string;
          cooldown_seconds: number;
        }>('select breaker_state, cooldown_seconds from endpoints where id = $1', [
          seeded.endpointId,
        ]);
        expect(epAfter429Probe.rows[0]).toEqual({ breaker_state: 'open', cooldown_seconds: 60 });

        // 5. Successful probe closes breaker with current_limit = 1, then ramps 1 -> 2 -> 4 -> 5
        await request(receiverApp).post('/_reset');
        await migratorPool.query(
          `update endpoints set open_until = now() - interval '1 second' where id = $1`,
          [seeded.endpointId],
        );
        await migratorPool.query(
          `update deliveries set next_attempt_at = now() - interval '1 second' where endpoint_id = $1 and status = 'pending'`,
          [seeded.endpointId],
        );
        await runSchedulerTick(schedulerPool, queue);
        await pollWorkerOnce(workerPool, queue, workerOpts);

        const epClosed = await migratorPool.query<{
          breaker_state: string;
          current_limit: number;
          cooldown_seconds: number;
        }>('select breaker_state, current_limit, cooldown_seconds from endpoints where id = $1', [
          seeded.endpointId,
        ]);
        expect(epClosed.rows[0]).toEqual({
          breaker_state: 'closed',
          current_limit: 1,
          cooldown_seconds: 30,
        });

        // Clear any leftover pending deliveries from earlier failure phases so each ramp step sends exactly 1 event
        await migratorPool.query('delete from deliveries where endpoint_id = $1', [
          seeded.endpointId,
        ]);

        // Subsequent successes ramp current_limit: 1 -> 2 -> 4 -> 5
        const observedLimits: number[] = [];
        for (let i = 0; i < 3; i++) {
          const evOk = await request(ingestionApp)
            .post('/v1/events')
            .set('authorization', `Bearer ${seeded.rawApiKey}`)
            .set('idempotency-key', `brk-ramp-${i}-${Date.now()}`)
            .send({ type: 'order.paid', data: { ramp: i } });
          expect(evOk.status).toBe(202);
          await runSchedulerTick(schedulerPool, queue);
          await pollWorkerOnce(workerPool, queue, workerOpts);
          const epRamp = await migratorPool.query<{ current_limit: number }>(
            'select current_limit from endpoints where id = $1',
            [seeded.endpointId],
          );
          observedLimits.push(epRamp.rows[0]!.current_limit);
        }
        expect(observedLimits).toEqual([2, 4, 5]);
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
  }
});
