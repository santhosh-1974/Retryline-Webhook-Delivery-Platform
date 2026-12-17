import request from 'supertest';
import { describe, expect, it } from 'vitest';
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
});
