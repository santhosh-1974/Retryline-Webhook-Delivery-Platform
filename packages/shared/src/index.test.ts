import { describe, expect, it } from 'vitest';
import {
  MetricsRegistry,
  canonicalJson,
  computeRequestHash,
  createEventBodySchema,
  createId,
  errorBody,
  formatOutboundPayload,
  generateApiKey,
  generateEndpointSecret,
  hashApiKey,
} from './index.js';

describe('shared helpers', () => {
  it('generates prefixed IDs', () => {
    const id = createId('evt');
    expect(id.startsWith('evt_')).toBe(true);
    expect(id.length).toBeGreaterThan(10);
  });

  it('builds the standard error response body', () => {
    expect(errorBody('invalid_request', 'Missing header')).toEqual({
      error: { code: 'invalid_request', message: 'Missing header' },
    });
  });

  it('computes identical request hashes regardless of object key order', () => {
    const h1 = computeRequestHash({
      type: 'order.paid',
      data: { b: 2, a: { y: true, x: [1, 2] } },
      orderingKey: 'order-1',
    });
    const h2 = computeRequestHash({
      type: 'order.paid',
      data: { a: { x: [1, 2], y: true }, b: 2 },
      orderingKey: 'order-1',
    });
    const h3 = computeRequestHash({
      type: 'order.paid',
      data: { a: { x: [2, 1], y: true }, b: 2 },
      orderingKey: 'order-1',
    });

    expect(h1).toBe(h2);
    expect(h1).not.toBe(h3);
    expect(canonicalJson({ b: 1, a: 2 })).toBe('{"a":2,"b":1}');
  });

  it('formats Prometheus metrics text output', () => {
    const registry = new MetricsRegistry();
    registry.register('retryline_up', 'Service up gauge', 'gauge', 1);
    registry.register('retryline_requests_total', 'Total requests', 'counter', 0);
    registry.inc('retryline_requests_total', 3);

    const output = registry.format();
    expect(output).toContain('# TYPE retryline_up gauge\nretryline_up 1');
    expect(output).toContain('# TYPE retryline_requests_total counter\nretryline_requests_total 3');
  });

  it('validates event payloads, formats outbound JSON, and creates prefixed keys/secrets', () => {
    const parsed = createEventBodySchema.parse({
      type: 'order.paid',
      data: { orderId: '101' },
      orderingKey: 'order-101',
    });
    expect(parsed.type).toBe('order.paid');

    expect(() =>
      createEventBodySchema.parse({ type: 'Order Paid!', data: { ok: true } }),
    ).toThrow();
    expect(() =>
      createEventBodySchema.parse({ type: 'order.paid', data: ['not-object'] }),
    ).toThrow();

    expect(formatOutboundPayload('evt_1', 'order.paid', '2026-01-01T00:00:00.000Z', { a: 1 })).toBe(
      '{"id":"evt_1","type":"order.paid","createdAt":"2026-01-01T00:00:00.000Z","data":{"a":1}}',
    );

    const key = generateApiKey();
    expect(key.rawKey.startsWith('whk_')).toBe(true);
    expect(key.keyHash).toBe(hashApiKey(key.rawKey));

    const secret = generateEndpointSecret();
    expect(secret.startsWith('whsec_')).toBe(true);
    expect(Buffer.from(secret.slice(6), 'base64').length).toBe(32);
  });
});
