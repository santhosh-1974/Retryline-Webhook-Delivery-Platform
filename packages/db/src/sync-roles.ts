import { parseEnvConfig } from '@retryline/config';
import { createPool, syncRolePasswords } from './index.js';

async function main(): Promise<void> {
  const config = parseEnvConfig();
  if (!config.DATABASE_URL_MIGRATOR) {
    throw new Error('DATABASE_URL_MIGRATOR is required to sync database roles');
  }

  const passwords = {
    retryline_ingestion: config.DB_PASSWORD_INGESTION ?? '',
    retryline_management: config.DB_PASSWORD_MANAGEMENT ?? '',
    retryline_scheduler: config.DB_PASSWORD_SCHEDULER ?? '',
    retryline_worker: config.DB_PASSWORD_WORKER ?? '',
  };

  const pool = createPool(config.DATABASE_URL_MIGRATOR, 2);
  try {
    await syncRolePasswords(pool, passwords);
    console.log('Synchronized PostgreSQL service role passwords.');
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
