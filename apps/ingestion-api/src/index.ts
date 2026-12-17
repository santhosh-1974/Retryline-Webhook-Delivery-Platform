import { parseEnvConfig } from '@retryline/config';
import { createPool, pingDb } from '@retryline/db';
import { createLogger } from '@retryline/shared';
import { createIngestionApp } from './app.js';

const config = parseEnvConfig();
const logger = createLogger('ingestion-api');
const pool = config.DATABASE_URL_INGESTION ? createPool(config.DATABASE_URL_INGESTION) : null;

const app = createIngestionApp({
  pool,
  checkReady: async () => (pool ? pingDb(pool) : false),
  logger,
});

app.listen(config.INGESTION_API_PORT, () => {
  logger.info('ingestion-api listening', { port: config.INGESTION_API_PORT });
});
