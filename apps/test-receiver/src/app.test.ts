import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createTestReceiverApp } from './app.js';

describe('test-receiver', () => {
  it('records incoming webhook payloads and supports configurable status responses', async () => {
    const app = createTestReceiverApp();

    const okRes = await request(app)
      .post('/webhook')
      .set('webhook-id', 'evt_123')
      .send({ id: 'evt_123', type: 'order.paid' });
    expect(okRes.status).toBe(200);

    const listRes = await request(app).get('/_requests');
    expect(listRes.status).toBe(200);
    expect(listRes.body.requests).toHaveLength(1);
    expect(listRes.body.requests[0].headers['webhook-id']).toBe('evt_123');

    await request(app)
      .post('/_control')
      .send(
        JSON.stringify({
          statusCode: 503,
          responseBody: 'down',
          headers: { 'content-type': 'text/plain' },
        }),
      );

    const failRes = await request(app).post('/webhook').send({ id: 'evt_124' });
    expect(failRes.status).toBe(503);
    expect(failRes.text).toBe('down');

    await request(app).post('/_reset');
    const resetList = await request(app).get('/_requests');
    expect(resetList.body.requests).toEqual([]);
  });
});
