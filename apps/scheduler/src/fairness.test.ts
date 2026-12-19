import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createPool } from '@retryline/db';
import { createId, type DeliveryQueue, type DeliveryQueueMessage } from '@retryline/shared';
import { MAX_IN_FLIGHT_PER_APP, claimDueDeliveries, computeFairAppSlices } from './scheduler.js';

function createMemoryQueue(): { queue: DeliveryQueue; sent: DeliveryQueueMessage[] } {
  const sent: DeliveryQueueMessage[] = [];
  const queue: DeliveryQueue = {
    sendDelivery: async (msg) => {
      sent.push(msg);
    },
    receiveDeliveries: async () => [],
    deleteDelivery: async () => undefined,
    getQueueDepth: async () => sent.length,
  };
  return { queue, sent };
}

describe('Phase 7 fairness and in-flight limits', () => {
  it('distributes tick budget fairly across competing applications', () => {
    const slices = computeFairAppSlices(['app_a', 'app_b', 'app_c'], 50);
    expect(slices.get('app_a')).toBe(17);
    expect(slices.get('app_b')).toBe(17);
    expect(slices.get('app_c')).toBe(16);
  });

  if (process.env.DATABASE_URL_MIGRATOR) {
    it('prevents a flooding application from starving another application and enforces 50 per-app and 5 per-endpoint caps', async () => {
      const migratorPool = createPool(process.env.DATABASE_URL_MIGRATOR!, 4);
      const schedulerPool = createPool(
        process.env.DATABASE_URL_SCHEDULER ?? process.env.DATABASE_URL_MIGRATOR!,
        4,
      );

      const userId = createId('usr');
      const appFlood = `app_00_flood_${Date.now()}`;
      const appHealthy = `app_99_healthy_${Date.now()}`;

      try {
        await migratorPool.query(
          `insert into users (id, email, password_hash) values ($1, $2, 'not-for-login')`,
          [userId, `fair-${Date.now()}@retryline.local`],
        );
        await migratorPool.query(
          `insert into applications (id, user_id, name) values ($1, $3, 'Flood App'), ($2, $3, 'Healthy App')`,
          [appFlood, appHealthy, userId],
        );

        const dummySecret = crypto.randomBytes(32);
        const floodEndpoints: string[] = [];
        for (let i = 0; i < 12; i++) {
          const epId = createId('ep');
          floodEndpoints.push(epId);
          await migratorPool.query(
            `insert into endpoints (id, application_id, url, secret_encrypted) values ($1, $2, 'http://127.0.0.1:3005/webhook', $3)`,
            [epId, appFlood, dummySecret],
          );
        }

        const healthyEp = createId('ep');
        await migratorPool.query(
          `insert into endpoints (id, application_id, url, secret_encrypted) values ($1, $2, 'http://127.0.0.1:3005/webhook', $3)`,
          [healthyEp, appHealthy, dummySecret],
        );

        // Insert 120 pending deliveries for Flood App (10 per endpoint across 12 endpoints)
        for (let i = 0; i < 120; i++) {
          const evtId = createId('evt');
          const delId = createId('del');
          const epId = floodEndpoints[i % floodEndpoints.length]!;
          await migratorPool.query(
            `insert into events (id, application_id, type, payload_text, request_hash, idempotency_key)
             values ($1, $2, 'order.paid', '{}', 'h', $3)`,
            [evtId, appFlood, `fk-${i}`],
          );
          await migratorPool.query(
            `insert into deliveries (id, application_id, event_id, endpoint_id, status)
             values ($1, $2, $3, $4, 'pending')`,
            [delId, appFlood, evtId, epId],
          );
        }

        // Insert 3 pending deliveries for Healthy App
        const healthyDeliveryIds: string[] = [];
        for (let i = 0; i < 3; i++) {
          const evtId = createId('evt');
          const delId = createId('del');
          healthyDeliveryIds.push(delId);
          await migratorPool.query(
            `insert into events (id, application_id, type, payload_text, request_hash, idempotency_key)
             values ($1, $2, 'order.paid', '{}', 'h', $3)`,
            [evtId, appHealthy, `hk-${i}`],
          );
          await migratorPool.query(
            `insert into deliveries (id, application_id, event_id, endpoint_id, status)
             values ($1, $2, $3, $4, 'pending')`,
            [delId, appHealthy, evtId, healthyEp],
          );
        }

        const mem = createMemoryQueue();
        // Run ticks until Healthy App's deliveries are claimed and Flood App reaches cap
        const tick1 = await claimDueDeliveries(schedulerPool, mem.queue, { batchSize: 50 });
        expect(tick1.claimed).toBeGreaterThan(0);

        const tick2 = await claimDueDeliveries(schedulerPool, mem.queue, {
          batchSize: 50,
          roundRobinCursor: tick1.nextCursor,
        });
        expect(tick2.claimed).toBeGreaterThan(0);

        // Healthy App's 3 deliveries must already be queued despite Flood App holding 120 backlog
        const healthyStates = await migratorPool.query<{ status: string }>(
          'select status from deliveries where id = any($1)',
          [healthyDeliveryIds],
        );
        expect(healthyStates.rows.map((r) => r.status)).toEqual(['queued', 'queued', 'queued']);

        // Flood App must never exceed 50 in-flight, and no endpoint may exceed 5 in-flight
        const floodInFlight = await migratorPool.query<{ cnt: number }>(
          `select count(*)::int as cnt from deliveries where application_id = $1 and status in ('queued', 'delivering')`,
          [appFlood],
        );
        expect(floodInFlight.rows[0]!.cnt).toBeLessThanOrEqual(MAX_IN_FLIGHT_PER_APP);

        const maxPerEp = await migratorPool.query<{ cnt: number }>(
          `select max(cnt)::int as cnt from (
             select count(*)::int as cnt from deliveries
             where application_id = $1 and status in ('queued', 'delivering')
             group by endpoint_id
           ) t`,
          [appFlood],
        );
        expect(maxPerEp.rows[0]!.cnt).toBeLessThanOrEqual(5);
      } finally {
        await migratorPool.query('delete from users where id = $1', [userId]);
        await Promise.all([migratorPool.end(), schedulerPool.end()]);
      }
    }, 30_000);
  }
});
