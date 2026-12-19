/* global __ENV, __VU, __ITER */
import http from 'k6/http';
import { check, sleep } from 'k6';
import { Trend } from 'k6/metrics';

const BASE_URL = __ENV.BASE_URL || 'http://localhost:3001';
const FLOOD_API_KEY = __ENV.FLOOD_API_KEY || '';
const HEALTHY_API_KEY = __ENV.HEALTHY_API_KEY || '';
const MEASURE_DELIVERY = (__ENV.MEASURE_DELIVERY || 'true') === 'true';

const healthyDeliveryDelayMs = new Trend('healthy_delivery_delay_ms', true);

export const options = {
  scenarios: {
    flood_producer: {
      executor: 'shared-iterations',
      exec: 'sendFlood',
      vus: 10,
      iterations: Number(__ENV.FLOOD_ITERATIONS || 2000),
      maxDuration: '2m',
    },
    healthy_probe: {
      executor: 'constant-arrival-rate',
      exec: 'sendHealthyAndPoll',
      rate: 2,
      timeUnit: '1s',
      duration: '30s',
      startTime: '3s',
      preAllocatedVUs: 10,
      maxVUs: 25,
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.02'],
    ...(MEASURE_DELIVERY ? { healthy_delivery_delay_ms: ['p(95)<5000'] } : {}),
  },
};

export function sendFlood() {
  if (!FLOOD_API_KEY) {
    throw new Error('Set FLOOD_API_KEY to the flooding application API key');
  }

  const res = http.post(
    `${BASE_URL}/v1/events`,
    JSON.stringify({ type: 'bulk.sync', data: { vu: __VU, iter: __ITER } }),
    {
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${FLOOD_API_KEY}`,
        'Idempotency-Key': `k6-flood-${__VU}-${__ITER}-${Date.now()}`,
      },
    },
  );
  check(res, {
    'flood accepted or rate-limited cleanly': (r) => r.status === 202 || r.status === 429,
  });
}

export function sendHealthyAndPoll() {
  if (!HEALTHY_API_KEY) {
    throw new Error('Set HEALTHY_API_KEY to the healthy application API key');
  }

  const startedAt = Date.now();
  const res = http.post(
    `${BASE_URL}/v1/events`,
    JSON.stringify({ type: 'order.paid', data: { healthy: true, iter: __ITER } }),
    {
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${HEALTHY_API_KEY}`,
        'Idempotency-Key': `k6-healthy-${__VU}-${__ITER}-${startedAt}`,
      },
    },
  );

  const ok = check(res, { 'healthy accepted 202': (r) => r.status === 202 });
  if (!ok || !MEASURE_DELIVERY) return;

  const eventId = res.json('id');
  const deadline = startedAt + 15000;
  while (Date.now() < deadline) {
    const statusRes = http.get(`${BASE_URL}/v1/events/${eventId}`, {
      headers: { Authorization: `Bearer ${HEALTHY_API_KEY}` },
    });
    if (statusRes.status === 200) {
      const deliveries = statusRes.json('deliveries') || [];
      if (deliveries.length > 0 && deliveries[0].status === 'succeeded') {
        healthyDeliveryDelayMs.add(Date.now() - startedAt);
        return;
      }
    }
    sleep(0.2);
  }
}
