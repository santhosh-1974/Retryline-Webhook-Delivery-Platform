import { parseEnvConfig } from '@retryline/config';
import { createLogger } from '@retryline/shared';

export const TEST_RECEIVER_SERVICE = 'test-receiver';

if (import.meta.url === `file://${process.argv[1]}`) {
  const config = parseEnvConfig();
  const logger = createLogger(TEST_RECEIVER_SERVICE);
  logger.info('test-receiver workspace ready', { port: config.TEST_RECEIVER_PORT });
}
