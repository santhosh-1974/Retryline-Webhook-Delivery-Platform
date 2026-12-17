import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createPool, listMigrationFiles, runMigrations, syncRolePasswords } from './index.js';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const repoMigrationsDir = path.resolve(currentDir, '../../../migrations');

describe('db migrations and roles', () => {
  it('lists repository SQL migrations in deterministic order', async () => {
    const files = await listMigrationFiles(repoMigrationsDir);
    expect(files).toEqual(['0001_roles.sql', '0002_initial_schema.sql', '0003_role_grants.sql']);
  });

  it('ignores non-sql files when listing migrations', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'retryline-migrations-'));
    try {
      await fs.writeFile(path.join(tmpDir, '0002_b.sql'), 'select 1;');
      await fs.writeFile(path.join(tmpDir, '0001_a.sql'), 'select 1;');
      await fs.writeFile(path.join(tmpDir, 'README.md'), 'ignore');

      const files = await listMigrationFiles(tmpDir);
      expect(files).toEqual(['0001_a.sql', '0002_b.sql']);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('rejects missing service role passwords before issuing SQL', async () => {
    const fakePool = {
      connect: async () => ({
        escapeLiteral: (v: string) => `'${v}'`,
        query: async () => ({ rows: [] }),
        release: () => undefined,
      }),
    };

    await expect(
      syncRolePasswords(fakePool as never, {
        retryline_ingestion: 'pw1',
        retryline_management: '',
        retryline_scheduler: 'pw3',
        retryline_worker: 'pw4',
      }),
    ).rejects.toThrow(/retryline_management/);
  });

  if (process.env.DATABASE_URL_MIGRATOR) {
    it('applies schema idempotently and enforces least-privilege role grants', async () => {
      const migratorPool = createPool(process.env.DATABASE_URL_MIGRATOR!, 2);
      try {
        const secondRun = await runMigrations(migratorPool, repoMigrationsDir);
        expect(secondRun).toEqual([]);

        const tablesResult = await migratorPool.query<{ tablename: string }>(
          `select tablename from pg_tables where schemaname = 'public' order by tablename`,
        );
        const tableNames = tablesResult.rows.map((r) => r.tablename);
        expect(tableNames).toEqual([
          'api_keys',
          'applications',
          'deliveries',
          'delivery_attempts',
          'endpoints',
          'events',
          'ordering_streams',
          'schema_migrations',
          'sessions',
          'users',
        ]);

        if (process.env.DATABASE_URL_INGESTION) {
          const ingestionPool = createPool(process.env.DATABASE_URL_INGESTION, 1);
          try {
            await expect(ingestionPool.query('select id from users limit 1')).rejects.toThrow();
            const evts = await ingestionPool.query('select id from events limit 1');
            expect(Array.isArray(evts.rows)).toBe(true);
          } finally {
            await ingestionPool.end();
          }
        }
      } finally {
        await migratorPool.end();
      }
    });
  }
});
