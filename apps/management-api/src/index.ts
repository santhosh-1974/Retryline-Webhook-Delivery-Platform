import { parseEnvConfig } from '@retryline/config';
import { createPool, pingDb } from '@retryline/db';
import {
  RedisRateLimiter,
  createLogger,
  createRedisClient,
  parseEncryptionKey,
} from '@retryline/shared';
import { createManagementApp } from './app.js';

const config = parseEnvConfig();
const logger = createLogger('management-api');
const pool = config.DATABASE_URL_MANAGEMENT ? createPool(config.DATABASE_URL_MANAGEMENT) : null;
const redis = config.REDIS_URL ? createRedisClient(config.REDIS_URL) : null;
const encryptionKey = config.SIGNING_KEY_ENCRYPTION_KEY
  ? parseEncryptionKey(config.SIGNING_KEY_ENCRYPTION_KEY)
  : null;

const app = createManagementApp({
  pool,
  cookieSecure: config.COOKIE_SECURE,
  allowedOrigin: config.APP_ORIGIN,
  encryptionKey,
  allowInsecureTargets: config.ALLOW_INSECURE_TARGETS,
  loginRateLimiter: redis ? new RedisRateLimiter(redis) : undefined,
  checkReady: async () => (pool ? pingDb(pool) : false),
  logger,
});

app.listen(config.MANAGEMENT_API_PORT, () => {
  logger.info('management-api listening', { port: config.MANAGEMENT_API_PORT });
});
