import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createIngestionApp } from './app.js';

describe('ingestion-api operational endpoints', () => {
  it('returns 200 on /healthz, readiness status on /readyz, and private /metrics', async () => {
    const app = createIngestionApp({ checkReady: async () => true });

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

  it('returns 503 on /readyz when database check fails', async () => {
    const app = createIngestionApp({ checkReady: async () => false });
    const readyz = await request(app).get('/readyz');
    expect(readyz.status).toBe(503);
    expect(readyz.body).toEqual({ status: 'not_ready', service: 'ingestion-api' });
  });
});
