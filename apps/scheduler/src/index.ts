import { parseEnvConfig } from '@retryline/config';
import { createPool, pingDb } from '@retryline/db';
import {
  SqsDeliveryQueue,
  createLogger,
  createSqsClient,
  ensureDeliveryQueue,
} from '@retryline/shared';
import { createSchedulerHealthServer } from './health.js';
import { runRetentionCleanup, runSchedulerTick } from './scheduler.js';

const config = parseEnvConfig();
const logger = createLogger('scheduler');
const pool = config.DATABASE_URL_SCHEDULER ? createPool(config.DATABASE_URL_SCHEDULER) : null;

const server = createSchedulerHealthServer(async () => (pool ? pingDb(pool) : false));

server.listen(config.SCHEDULER_HEALTH_PORT, () => {
  logger.info('scheduler health server listening', { port: config.SCHEDULER_HEALTH_PORT });
});

async function startScheduler(): Promise<void> {
  if (!pool) return;

  const sqsClient = createSqsClient({
    region: config.SQS_REGION,
    endpoint: config.SQS_ENDPOINT,
  });
  const queueUrl =
    config.SQS_QUEUE_URL && !config.SQS_ENDPOINT
      ? config.SQS_QUEUE_URL
      : await ensureDeliveryQueue(sqsClient, 'retryline-deliveries');
  const queue = new SqsDeliveryQueue(sqsClient, queueUrl);

  let stopped = false;
  let lastRetentionAt = 0;
  let roundRobinCursor: string | null = null;
  const ONE_DAY_MS = 24 * 60 * 60 * 1000;

  const loop = async (): Promise<void> => {
    while (!stopped) {
      try {
        const tick = await runSchedulerTick(pool, queue, { roundRobinCursor }, logger);
        roundRobinCursor = tick.nextCursor;
        if (Date.now() - lastRetentionAt >= ONE_DAY_MS) {
          await runRetentionCleanup(pool, logger);
          lastRetentionAt = Date.now();
        }
      } catch (error) {
        logger.error('scheduler tick failed', {
          error: error instanceof Error ? error.message : String(error),
        });
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  };

  void loop();

  process.on('SIGTERM', () => {
    stopped = true;
    server.close();
  });
}

void startScheduler();
