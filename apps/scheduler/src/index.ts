import { parseEnvConfig } from '@retryline/config';
import { createPool, pingDb } from '@retryline/db';
import { createLogger } from '@retryline/shared';
import { createSchedulerHealthServer } from './health.js';

const config = parseEnvConfig();
const logger = createLogger('scheduler');
const pool = config.DATABASE_URL_SCHEDULER ? createPool(config.DATABASE_URL_SCHEDULER) : null;

const server = createSchedulerHealthServer(async () => (pool ? pingDb(pool) : false));

server.listen(config.SCHEDULER_HEALTH_PORT, () => {
  logger.info('scheduler health server listening', { port: config.SCHEDULER_HEALTH_PORT });
});
