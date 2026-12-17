import http from 'node:http';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createPool, pingDb, seedDevFixtures } from '@retryline/db';
import { createIngestionApp } from '../../ingestion-api/src/app.js';
import { createTestReceiverApp } from '../../test-receiver/src/app.js';
import { processOnePendingDelivery } from './phase1-worker.js';

describe('Phase 1 end-to-end path', () => {
  if (process.env.DATABASE_URL_MIGRATOR) {
    it('accepts an event via POST /v1/events, delivers it via DB worker to test-receiver, and marks it succeeded', async () => {
      const migratorPool = createPool(process.env.DATABASE_URL_MIGRATOR!, 2);
      const ingestionPool = createPool(
        process.env.DATABASE_URL_INGESTION ?? process.env.DATABASE_URL_MIGRATOR!,
        2,
      );
      const workerPool = createPool(
        process.env.DATABASE_URL_WORKER ?? process.env.DATABASE_URL_MIGRATOR!,
        2,
      );

      const receiverApp = createTestReceiverApp();
      const receiverServer = http.createServer(receiverApp);
      await new Promise<void>((resolve) => receiverServer.listen(0, '127.0.0.1', resolve));
      const addr = receiverServer.address() as { port: number };
      const endpointUrl = `http://127.0.0.1:${addr.port}/webhook`;

      let userId = '';
      try {
        const seeded = await seedDevFixtures(migratorPool, {
          email: `phase1-${Date.now()}@retryline.local`,
          applicationName: `phase1-app-${Date.now()}`,
          endpointUrl,
        });
        userId = seeded.userId;

        const ingestionApp = createIngestionApp({
          pool: ingestionPool,
          checkReady: () => pingDb(ingestionPool),
        });

        const unauthRes = await request(ingestionApp)
          .post('/v1/events')
          .set('idempotency-key', 'k1')
          .send({ type: 'order.paid', data: { orderId: '101' } });
        expect(unauthRes.status).toBe(401);

        const missingKeyRes = await request(ingestionApp)
          .post('/v1/events')
          .set('authorization', `Bearer ${seeded.rawApiKey}`)
          .send({ type: 'order.paid', data: { orderId: '101' } });
        expect(missingKeyRes.status).toBe(400);

        const acceptRes = await request(ingestionApp)
          .post('/v1/events')
          .set('authorization', `Bearer ${seeded.rawApiKey}`)
          .set('idempotency-key', `idem-${Date.now()}`)
          .send({ type: 'order.paid', data: { orderId: '101' } });

        expect(acceptRes.status).toBe(202);
        expect(acceptRes.body.id).toMatch(/^evt_/);
        expect(acceptRes.body.deliveries).toBe(1);

        const outcome = await processOnePendingDelivery(workerPool);
        expect(outcome).not.toBeNull();
        expect(outcome?.eventId).toBe(acceptRes.body.id);
        expect(outcome?.status).toBe('succeeded');
        expect(outcome?.statusCode).toBe(200);

        const receivedRes = await request(receiverApp).get('/_requests');
        expect(receivedRes.status).toBe(200);
        expect(receivedRes.body.requests).toHaveLength(1);
        expect(receivedRes.body.requests[0].headers['webhook-id']).toBe(acceptRes.body.id);
        expect(receivedRes.body.requests[0].body).toMatchObject({
          id: acceptRes.body.id,
          type: 'order.paid',
          data: { orderId: '101' },
        });

        const statusRes = await request(ingestionApp)
          .get(`/v1/events/${acceptRes.body.id}`)
          .set('authorization', `Bearer ${seeded.rawApiKey}`);

        expect(statusRes.status).toBe(200);
        expect(statusRes.body.deliveries[0].status).toBe('succeeded');
        expect(statusRes.body.deliveries[0].attemptCount).toBe(1);
      } finally {
        if (userId) {
          await migratorPool.query('delete from users where id = $1', [userId]);
        }
        await new Promise<void>((resolve) => receiverServer.close(() => resolve()));
        await Promise.all([migratorPool.end(), ingestionPool.end(), workerPool.end()]);
      }
    });
  } else {
    it('exports processOnePendingDelivery', () => {
      expect(typeof processOnePendingDelivery).toBe('function');
    });
  }
});
