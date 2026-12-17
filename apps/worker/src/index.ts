import { parseEnvConfig } from '@retryline/config';
import { createPool, pingDb } from '@retryline/db';
import { createLogger } from '@retryline/shared';
import { createWorkerHealthServer } from './health.js';

const config = parseEnvConfig();
const logger = createLogger('worker');
const pool = config.DATABASE_URL_WORKER ? createPool(config.DATABASE_URL_WORKER) : null;

const server = createWorkerHealthServer(async () => (pool ? pingDb(pool) : false));

server.listen(config.WORKER_HEALTH_PORT, () => {
  logger.info('worker health server listening', { port: config.WORKER_HEALTH_PORT });
});
