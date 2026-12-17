import { pathToFileURL } from 'node:url';
import { parseEnvConfig } from '@retryline/config';
import { createLogger } from '@retryline/shared';
import { createTestReceiverApp } from './app.js';

export { createTestReceiverApp } from './app.js';

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const config = parseEnvConfig();
  const logger = createLogger('test-receiver');
  const app = createTestReceiverApp();

  app.listen(config.TEST_RECEIVER_PORT, () => {
    logger.info('test-receiver listening', { port: config.TEST_RECEIVER_PORT });
  });
}
