import { parseEnvConfig } from '@retryline/config';
import { createPool, pingDb } from '@retryline/db';
import { createLogger } from '@retryline/shared';
import { createWorkerHealthServer } from './health.js';
import { processOnePendingDelivery } from './phase1-worker.js';

const config = parseEnvConfig();
const logger = createLogger('worker');
const pool = config.DATABASE_URL_WORKER ? createPool(config.DATABASE_URL_WORKER) : null;

const server = createWorkerHealthServer(async () => (pool ? pingDb(pool) : false));

server.listen(config.WORKER_HEALTH_PORT, () => {
  logger.info('worker health server listening', { port: config.WORKER_HEALTH_PORT });
});

if (pool) {
  let stopped = false;
  const poll = async (): Promise<void> => {
    while (!stopped) {
      try {
        const processed = await processOnePendingDelivery(pool, logger);
        if (!processed) {
          await new Promise((resolve) => setTimeout(resolve, 250));
        }
      } catch (error) {
        logger.error('phase 1 worker loop error', {
          error: error instanceof Error ? error.message : String(error),
        });
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    }
  };

  void poll();

  process.on('SIGTERM', () => {
    stopped = true;
    server.close();
  });
}
