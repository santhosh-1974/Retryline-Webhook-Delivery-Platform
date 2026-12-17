import { describe, expect, it } from 'vitest';
import {
  MetricsRegistry,
  canonicalJson,
  computeRequestHash,
  createId,
  errorBody,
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
});
