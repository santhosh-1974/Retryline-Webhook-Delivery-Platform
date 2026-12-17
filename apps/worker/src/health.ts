import type { Server } from 'node:http';
import { MetricsRegistry, createOperationalServer } from '@retryline/shared';

export function createWorkerHealthServer(checkReady: () => Promise<boolean>): Server {
  const metrics = new MetricsRegistry();
  metrics.register('retryline_worker_up', 'Whether worker is running', 'gauge', 1);
  return createOperationalServer({
    service: 'worker',
    checkReady,
    metrics,
  });
}
