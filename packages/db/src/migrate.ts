import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnvConfig } from '@retryline/config';
import { createPool, runMigrations } from './index.js';

async function main(): Promise<void> {
  const config = parseEnvConfig();
  if (!config.DATABASE_URL_MIGRATOR) {
    throw new Error('DATABASE_URL_MIGRATOR is required to run migrations');
  }

  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const migrationsDir = path.resolve(currentDir, '../../../migrations');
  const pool = createPool(config.DATABASE_URL_MIGRATOR, 2);

  try {
    const applied = await runMigrations(pool, migrationsDir);
    if (applied.length === 0) {
      console.log('No new migrations to apply.');
    } else {
      console.log(`Applied migrations: ${applied.join(', ')}`);
    }
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
