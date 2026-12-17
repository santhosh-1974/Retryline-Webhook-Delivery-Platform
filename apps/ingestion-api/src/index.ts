import { parseEnvConfig } from '@retryline/config';
import { createPool, pingDb } from '@retryline/db';
import { RedisRateLimiter, createLogger, createRedisClient } from '@retryline/shared';
import { createIngestionApp } from './app.js';

const config = parseEnvConfig();
const logger = createLogger('ingestion-api');
const pool = config.DATABASE_URL_INGESTION ? createPool(config.DATABASE_URL_INGESTION) : null;
const redis = config.REDIS_URL ? createRedisClient(config.REDIS_URL) : null;
const rateLimiter = redis ? new RedisRateLimiter(redis) : undefined;

const app = createIngestionApp({
  pool,
  rateLimiter,
  checkReady: async () => {
    if (!pool) return false;
    const dbOk = await pingDb(pool);
    if (!dbOk) return false;
    if (redis) {
      try {
        return (await redis.ping()) === 'PONG';
      } catch {
        return false;
      }
    }
    return true;
  },
  logger,
});

app.listen(config.INGESTION_API_PORT, () => {
  logger.info('ingestion-api listening', { port: config.INGESTION_API_PORT });
});
