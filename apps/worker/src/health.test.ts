import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createWorkerHealthServer } from './health.js';

describe('worker operational server', () => {
  it('exposes /healthz, /readyz, and /metrics', async () => {
    const server = createWorkerHealthServer(async () => true);

    const healthz = await request(server).get('/healthz');
    expect(healthz.status).toBe(200);
    expect(healthz.body).toEqual({ status: 'ok', service: 'worker' });

    const readyz = await request(server).get('/readyz');
    expect(readyz.status).toBe(200);
    expect(readyz.body).toEqual({ status: 'ready', service: 'worker' });

    const metrics = await request(server).get('/metrics');
    expect(metrics.status).toBe(200);
    expect(metrics.text).toContain('retryline_worker_up 1');
  });
});
