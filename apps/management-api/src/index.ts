import { parseEnvConfig } from '@retryline/config';
import { createPool, pingDb } from '@retryline/db';
import { createLogger } from '@retryline/shared';
import { createManagementApp } from './app.js';

const config = parseEnvConfig();
const logger = createLogger('management-api');
const pool = config.DATABASE_URL_MANAGEMENT ? createPool(config.DATABASE_URL_MANAGEMENT) : null;

const app = createManagementApp({
  checkReady: async () => (pool ? pingDb(pool) : false),
});

app.listen(config.MANAGEMENT_API_PORT, () => {
  logger.info('management-api listening', { port: config.MANAGEMENT_API_PORT });
});
