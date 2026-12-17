import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createPool, pingDb, seedDevFixtures } from '@retryline/db';
import { RedisRateLimiter, createRedisClient } from '@retryline/shared';
import { createIngestionApp } from './app.js';

describe('ingestion-api operational and validation paths', () => {
  it('returns 200 on /healthz, readiness status on /readyz, and private /metrics', async () => {
    const app = createIngestionApp({ pool: null, checkReady: async () => true });

    const healthz = await request(app).get('/healthz');
    expect(healthz.status).toBe(200);
    expect(healthz.body).toEqual({ status: 'ok', service: 'ingestion-api' });

    const readyz = await request(app).get('/readyz');
    expect(readyz.status).toBe(200);
    expect(readyz.body).toEqual({ status: 'ready', service: 'ingestion-api' });

    const metrics = await request(app).get('/metrics');
    expect(metrics.status).toBe(200);
    expect(metrics.text).toContain('retryline_ingestion_up 1');

    const proxiedMetrics = await request(app)
      .get('/metrics')
      .set('x-forwarded-for', '203.0.113.10');
    expect(proxiedMetrics.status).toBe(403);
  });

  it('returns 503 on /readyz and POST /v1/events when database pool is unavailable', async () => {
    const app = createIngestionApp({ pool: null, checkReady: async () => false });
    const readyz = await request(app).get('/readyz');
    expect(readyz.status).toBe(503);

    const ingestRes = await request(app)
      .post('/v1/events')
      .set('authorization', 'Bearer whk_test')
      .set('idempotency-key', 'key-1')
      .send({ type: 'order.paid', data: { id: 1 } });

    expect(ingestRes.status).toBe(503);
    expect(ingestRes.body).toEqual({
      error: { code: 'service_unavailable', message: 'Database unavailable' },
    });
  });

  it('rejects payloads over 256 KB with 413', async () => {
    const app = createIngestionApp({ pool: null, checkReady: async () => false });
    const huge = 'a'.repeat(270 * 1024);

    const res = await request(app)
      .post('/v1/events')
      .set('content-type', 'application/json')
      .send(JSON.stringify({ type: 'order.paid', data: { huge } }));

    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe('payload_too_large');
  });

  if (process.env.DATABASE_URL_MIGRATOR) {
    it('enforces idempotency for sequential, conflicting, and concurrent duplicate keys', async () => {
      const migratorPool = createPool(process.env.DATABASE_URL_MIGRATOR!, 2);
      const ingestionPool = createPool(
        process.env.DATABASE_URL_INGESTION ?? process.env.DATABASE_URL_MIGRATOR!,
        10,
      );

      let userId = '';
      try {
        const seeded = await seedDevFixtures(migratorPool, {
          email: `idem-${Date.now()}@retryline.local`,
          applicationName: `idem-app-${Date.now()}`,
          endpointUrl: 'http://127.0.0.1:3005/webhook',
        });
        userId = seeded.userId;

        const app = createIngestionApp({
          pool: ingestionPool,
          checkReady: () => pingDb(ingestionPool),
        });

        const key = `idem-seq-${Date.now()}`;
        const first = await request(app)
          .post('/v1/events')
          .set('authorization', `Bearer ${seeded.rawApiKey}`)
          .set('idempotency-key', key)
          .send({ type: 'order.paid', data: { b: 2, a: 1 } });
        expect(first.status).toBe(202);

        // Same key and logically identical body (different JSON key order) returns original event.
        const replay = await request(app)
          .post('/v1/events')
          .set('authorization', `Bearer ${seeded.rawApiKey}`)
          .set('idempotency-key', key)
          .send({ type: 'order.paid', data: { a: 1, b: 2 } });
        expect(replay.status).toBe(202);
        expect(replay.body).toEqual(first.body);

        // Same key with different body returns 409 conflict.
        const conflict = await request(app)
          .post('/v1/events')
          .set('authorization', `Bearer ${seeded.rawApiKey}`)
          .set('idempotency-key', key)
          .send({ type: 'order.paid', data: { a: 1, b: 999 } });
        expect(conflict.status).toBe(409);
        expect(conflict.body.error.code).toBe('idempotency_conflict');

        // Concurrent duplicates create exactly one event.
        const concurrentKey = `idem-conc-${Date.now()}`;
        const responses = await Promise.all(
          Array.from({ length: 10 }, () =>
            request(app)
              .post('/v1/events')
              .set('authorization', `Bearer ${seeded.rawApiKey}`)
              .set('idempotency-key', concurrentKey)
              .send({ type: 'order.paid', data: { orderId: 'concurrent-1' } }),
          ),
        );
        for (const res of responses) {
          expect(res.status).toBe(202);
          expect(res.body.id).toBe(responses[0]!.body.id);
          expect(res.body.deliveries).toBe(1);
        }

        const countRes = await migratorPool.query<{ cnt: number }>(
          'select count(*)::int as cnt from events where application_id = $1 and idempotency_key = $2',
          [seeded.applicationId, concurrentKey],
        );
        expect(countRes.rows[0]?.cnt).toBe(1);

        // Revoked key is rejected on the next request
        await migratorPool.query('update api_keys set revoked_at = now() where id = $1', [
          seeded.apiKeyId,
        ]);
        const revokedRes = await request(app)
          .post('/v1/events')
          .set('authorization', `Bearer ${seeded.rawApiKey}`)
          .set('idempotency-key', `revoked-${Date.now()}`)
          .send({ type: 'order.paid', data: { id: 'after-revoke' } });
        expect(revokedRes.status).toBe(401);

        // Rate limit returns 429 with Retry-After
        if (process.env.REDIS_URL) {
          await migratorPool.query('update api_keys set revoked_at = null where id = $1', [
            seeded.apiKeyId,
          ]);
          const redis = createRedisClient(process.env.REDIS_URL);
          try {
            const limitedApp = createIngestionApp({
              pool: ingestionPool,
              checkReady: () => pingDb(ingestionPool),
              rateLimiter: {
                checkIngestionLimit: (appId) =>
                  new RedisRateLimiter(redis).checkIngestionLimit(appId, 2),
              },
            });

            for (let i = 0; i < 2; i++) {
              const okRes = await request(limitedApp)
                .post('/v1/events')
                .set('authorization', `Bearer ${seeded.rawApiKey}`)
                .set('idempotency-key', `rl-ok-${i}-${Date.now()}`)
                .send({ type: 'order.paid', data: { i } });
              expect(okRes.status).toBe(202);
            }

            const blockedRes = await request(limitedApp)
              .post('/v1/events')
              .set('authorization', `Bearer ${seeded.rawApiKey}`)
              .set('idempotency-key', `rl-block-${Date.now()}`)
              .send({ type: 'order.paid', data: { i: 3 } });
            expect(blockedRes.status).toBe(429);
            expect(Number(blockedRes.headers['retry-after'])).toBeGreaterThanOrEqual(1);
          } finally {
            await redis.quit();
          }
        }
      } finally {
        if (userId) {
          await migratorPool.query('delete from users where id = $1', [userId]);
        }
        await Promise.all([migratorPool.end(), ingestionPool.end()]);
      }
    });
  }
});
