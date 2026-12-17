import type { Server } from 'node:http';
import { MetricsRegistry, createOperationalServer } from '@retryline/shared';

export function createSchedulerHealthServer(checkReady: () => Promise<boolean>): Server {
  const metrics = new MetricsRegistry();
  metrics.register('retryline_scheduler_up', 'Whether scheduler is running', 'gauge', 1);
  return createOperationalServer({
    service: 'scheduler',
    checkReady,
    metrics,
  });
}
