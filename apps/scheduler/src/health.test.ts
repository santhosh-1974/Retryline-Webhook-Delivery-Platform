import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createSchedulerHealthServer } from './health.js';

describe('scheduler operational server', () => {
  it('exposes /healthz, /readyz, and /metrics', async () => {
    const server = createSchedulerHealthServer(async () => true);

    const healthz = await request(server).get('/healthz');
    expect(healthz.status).toBe(200);
    expect(healthz.body).toEqual({ status: 'ok', service: 'scheduler' });

    const readyz = await request(server).get('/readyz');
    expect(readyz.status).toBe(200);
    expect(readyz.body).toEqual({ status: 'ready', service: 'scheduler' });

    const metrics = await request(server).get('/metrics');
    expect(metrics.status).toBe(200);
    expect(metrics.text).toContain('retryline_scheduler_up 1');
  });
});
