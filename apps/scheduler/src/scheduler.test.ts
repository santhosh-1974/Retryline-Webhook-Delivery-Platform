import { describe, expect, it } from 'vitest';
import { createPool, seedDevFixtures } from '@retryline/db';
import type { DeliveryQueue, DeliveryQueueMessage } from '@retryline/shared';
import {
  claimDueDeliveries,
  expireOldDeliveries,
  recoverExpiredLeases,
  runRetentionCleanup,
} from './scheduler.js';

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

describe('scheduler reliability', () => {
  if (process.env.DATABASE_URL_MIGRATOR) {
    it('prevents two concurrent schedulers from claiming the same row twice and recovers crashed SQS publishes', async () => {
      const migratorPool = createPool(process.env.DATABASE_URL_MIGRATOR!, 4);
      const schedulerPool = createPool(
        process.env.DATABASE_URL_SCHEDULER ?? process.env.DATABASE_URL_MIGRATOR!,
        4,
      );

      let userId = '';
      try {
        const seeded = await seedDevFixtures(migratorPool, {
          email: `sched-${Date.now()}@retryline.local`,
          applicationName: `sched-app-${Date.now()}`,
          endpointUrl: 'http://127.0.0.1:3005/webhook',
        });
        userId = seeded.userId;

        await migratorPool.query(
          `insert into events (id, application_id, type, payload_text, request_hash, idempotency_key)
           values ('evt_sched_1', $1, 'order.paid', '{"id":"evt_sched_1"}', 'hash1', 'k1'),
                  ('evt_sched_2', $1, 'order.paid', '{"id":"evt_sched_2"}', 'hash2', 'k2')`,
          [seeded.applicationId],
        );
        await migratorPool.query(
          `insert into deliveries (id, application_id, event_id, endpoint_id, status)
           values ('del_sched_1', $1, 'evt_sched_1', $2, 'pending'),
                  ('del_sched_2', $1, 'evt_sched_2', $2, 'pending')`,
          [seeded.applicationId, seeded.endpointId],
        );

        // Two concurrent schedulers claiming batchSize=1 each must never overlap.
        const q1 = createMemoryQueue();
        const q2 = createMemoryQueue();
        const [r1, r2] = await Promise.all([
          claimDueDeliveries(schedulerPool, q1.queue, { batchSize: 1 }),
          claimDueDeliveries(schedulerPool, q2.queue, { batchSize: 1 }),
        ]);

        expect(r1.claimed + r2.claimed).toBe(2);
        const ids = [...q1.sent.map((m) => m.deliveryId), ...q2.sent.map((m) => m.deliveryId)];
        expect(new Set(ids).size).toBe(2);

        // Simulate scheduler crash before SQS send on a third delivery.
        await migratorPool.query(
          `insert into events (id, application_id, type, payload_text, request_hash, idempotency_key)
           values ('evt_sched_3', $1, 'order.paid', '{"id":"evt_sched_3"}', 'hash3', 'k3')`,
          [seeded.applicationId],
        );
        await migratorPool.query(
          `insert into deliveries (id, application_id, event_id, endpoint_id, status)
           values ('del_sched_3', $1, 'evt_sched_3', $2, 'pending')`,
          [seeded.applicationId, seeded.endpointId],
        );

        const q3 = createMemoryQueue();
        const crashed = await claimDueDeliveries(schedulerPool, q3.queue, {
          batchSize: 10,
          simulateCrashBeforeSqsSend: true,
        });
        expect(crashed.claimed).toBe(1);
        expect(crashed.enqueued).toBe(0);

        // Backdate lease_expires_at to simulate 5 minutes passing -> recovery returns it to pending.
        await migratorPool.query(
          `update deliveries set lease_expires_at = now() - interval '1 second' where id = 'del_sched_3'`,
        );
        const recovered = await recoverExpiredLeases(schedulerPool);
        expect(recovered).toBeGreaterThanOrEqual(1);

        const rowRes = await migratorPool.query<{ status: string; lease_token: string }>(
          `select status, lease_token::text from deliveries where id = 'del_sched_3'`,
        );
        expect(rowRes.rows[0]?.status).toBe('pending');

        // Re-claim and send succeeds with bumped lease_token.
        const reclaim = await claimDueDeliveries(schedulerPool, q3.queue, { batchSize: 10 });
        expect(reclaim.enqueued).toBe(1);
        expect(q3.sent[0]?.deliveryId).toBe('del_sched_3');
        expect(q3.sent[0]?.leaseToken).toBe('2');

        // Expire a delivery past its 7-day window (including paused endpoints).
        await migratorPool.query(`update endpoints set status = 'paused' where id = $1`, [
          seeded.endpointId,
        ]);
        await migratorPool.query(
          `insert into events (id, application_id, type, payload_text, request_hash, idempotency_key, created_at)
           values ('evt_sched_old', $1, 'order.paid', '{"id":"evt_sched_old"}', 'hash4', 'k4', now() - interval '31 days')`,
          [seeded.applicationId],
        );
        await migratorPool.query(
          `insert into deliveries (id, application_id, event_id, endpoint_id, status, expires_at)
           values ('del_sched_old', $1, 'evt_sched_old', $2, 'pending', now() - interval '1 minute')`,
          [seeded.applicationId, seeded.endpointId],
        );

        const expiredCount = await expireOldDeliveries(schedulerPool);
        expect(expiredCount).toBeGreaterThanOrEqual(1);

        const oldDel = await migratorPool.query<{ status: string }>(
          `select status from deliveries where id = 'del_sched_old'`,
        );
        expect(oldDel.rows[0]?.status).toBe('dead');

        const retention = await runRetentionCleanup(schedulerPool);
        expect(retention.deletedEvents).toBeGreaterThanOrEqual(1);
      } finally {
        if (userId) {
          await migratorPool.query('delete from users where id = $1', [userId]);
        }
        await Promise.all([migratorPool.end(), schedulerPool.end()]);
      }
    });
  } else {
    it('exports scheduler tick functions', () => {
      expect(typeof claimDueDeliveries).toBe('function');
      expect(typeof recoverExpiredLeases).toBe('function');
    });
  }
});
