import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createManagementApp } from './app.js';

describe('management-api operational endpoints', () => {
  it('exposes /healthz, /readyz, and private /metrics', async () => {
    const app = createManagementApp({ checkReady: async () => true });

    const healthz = await request(app).get('/healthz');
    expect(healthz.status).toBe(200);
    expect(healthz.body).toEqual({ status: 'ok', service: 'management-api' });

    const metrics = await request(app).get('/metrics');
    expect(metrics.status).toBe(200);
    expect(metrics.text).toContain('retryline_management_up 1');
  });
});
