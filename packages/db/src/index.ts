import { promises as fs } from 'node:fs';
import path from 'node:path';
import pg from 'pg';

const { Pool } = pg;
export type Pool = pg.Pool;
export type PoolClient = pg.PoolClient;

export const SERVICE_ROLES = [
  'retryline_ingestion',
  'retryline_management',
  'retryline_scheduler',
  'retryline_worker',
] as const;

export type ServiceRole = (typeof SERVICE_ROLES)[number];

/** Create a PostgreSQL connection pool for the given connection string. */
export function createPool(connectionString: string, max = 10): pg.Pool {
  return new Pool({ connectionString, max });
}

/** Verify PostgreSQL connectivity for readiness probes. */
export async function pingDb(pool: pg.Pool): Promise<boolean> {
  try {
    await pool.query('select 1');
    return true;
  } catch {
    return false;
  }
}

/** List `.sql` migration filenames sorted in execution order. */
export async function listMigrationFiles(migrationsDir: string): Promise<string[]> {
  const entries = await fs.readdir(migrationsDir, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.sql'))
    .map((entry) => entry.name)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** Apply any unapplied `.sql` migrations inside per-file transactions. */
export async function runMigrations(pool: pg.Pool, migrationsDir: string): Promise<string[]> {
  await pool.query(`
    create table if not exists schema_migrations (
      filename text primary key,
      applied_at timestamptz not null default now()
    )
  `);

  const files = await listMigrationFiles(migrationsDir);
  const existingResult = await pool.query<{ filename: string }>(
    'select filename from schema_migrations',
  );
  const applied = new Set(existingResult.rows.map((row) => row.filename));

  const newlyApplied: string[] = [];
  for (const filename of files) {
    if (applied.has(filename)) {
      continue;
    }
    const sql = await fs.readFile(path.join(migrationsDir, filename), 'utf8');
    const client = await pool.connect();
    try {
      await client.query('begin');
      await client.query(sql);
      await client.query('insert into schema_migrations (filename) values ($1)', [filename]);
      await client.query('commit');
      newlyApplied.push(filename);
    } catch (error) {
      await client.query('rollback');
      throw error;
    } finally {
      client.release();
    }
  }

  return newlyApplied;
}

/** Update PostgreSQL service role passwords from runtime environment values without storing secrets in SQL. */
export async function syncRolePasswords(
  pool: pg.Pool,
  passwords: Record<ServiceRole, string>,
): Promise<void> {
  const client = await pool.connect();
  try {
    for (const role of SERVICE_ROLES) {
      const password = passwords[role];
      if (!password) {
        throw new Error(`Missing password for database role: ${role}`);
      }
      const escapedPassword = client.escapeLiteral(password);
      await client.query(`alter role ${role} with login password ${escapedPassword}`);
    }
  } finally {
    client.release();
  }
}

export { seedDevFixtures, type DevSeedOptions, type DevSeedResult } from './seed.js';
