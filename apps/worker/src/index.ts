import { parseEnvConfig } from '@retryline/config';
import { createPool, pingDb } from '@retryline/db';
import {
  SqsDeliveryQueue,
  createLogger,
  createSqsClient,
  ensureDeliveryQueue,
  parseEncryptionKey,
} from '@retryline/shared';
import { createWorkerHealthServer } from './health.js';
import { pollWorkerOnce } from './worker.js';

const config = parseEnvConfig();
const logger = createLogger('worker');
const pool = config.DATABASE_URL_WORKER ? createPool(config.DATABASE_URL_WORKER) : null;

const server = createWorkerHealthServer(async () => (pool ? pingDb(pool) : false));

server.listen(config.WORKER_HEALTH_PORT, () => {
  logger.info('worker health server listening', { port: config.WORKER_HEALTH_PORT });
});

async function startWorker(): Promise<void> {
  if (!pool) return;
  if (!config.SIGNING_KEY_ENCRYPTION_KEY) {
    throw new Error('SIGNING_KEY_ENCRYPTION_KEY is required to start worker');
  }
  const encryptionKey = parseEncryptionKey(config.SIGNING_KEY_ENCRYPTION_KEY);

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
  const loop = async (): Promise<void> => {
    while (!stopped) {
      try {
        await pollWorkerOnce(pool, queue, {
          encryptionKey,
          allowInsecureTargets: config.ALLOW_INSECURE_TARGETS,
          maxMessages: 10,
          waitTimeSeconds: 5,
          logger,
        });
      } catch (error) {
        logger.error('worker poll error', {
          error: error instanceof Error ? error.message : String(error),
        });
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    }
  };

  void loop();

  process.on('SIGTERM', () => {
    stopped = true;
    server.close();
  });
}

void startWorker();
