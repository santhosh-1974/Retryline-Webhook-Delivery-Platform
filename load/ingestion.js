/* global __ENV, __VU, __ITER */
import http from 'k6/http';
import { check } from 'k6';

const BASE_URL = __ENV.BASE_URL || 'http://localhost:3001';
const API_KEY = __ENV.API_KEY || '';

export const options = {
  scenarios: {
    sustained_ingestion: {
      executor: 'constant-arrival-rate',
      rate: Number(__ENV.RATE || 100),
      timeUnit: '1s',
      duration: __ENV.DURATION || '30s',
      preAllocatedVUs: 20,
      maxVUs: 100,
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['p(95)<200'],
  },
};

export default function () {
  if (!API_KEY) {
    throw new Error('Set API_KEY environment variable to a valid whk_ ingestion key');
  }

  const idemKey = `k6-ing-${__VU}-${__ITER}-${Date.now()}`;
  const payload = JSON.stringify({
    type: 'order.paid',
    data: {
      vu: __VU,
      iter: __ITER,
      amount: 1999,
    },
  });

  const res = http.post(`${BASE_URL}/v1/events`, payload, {
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${API_KEY}`,
      'Idempotency-Key': idemKey,
    },
  });

  check(res, {
    'status is 202': (r) => r.status === 202,
  });
}
