import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { parseEnvConfig } from '@retryline/config';
import {
  createId,
  encryptSecret,
  generateApiKey,
  generateEndpointSecret,
  parseEncryptionKey,
} from '@retryline/shared';
import { createPool, type Pool } from './index.js';

export interface DevSeedOptions {
  email?: string;
  applicationName?: string;
  endpointUrl?: string;
  eventTypes?: string[];
  rawApiKey?: string;
  signingSecret?: string;
  encryptionKeyHex?: string;
  secretEncrypted?: Buffer;
}

export interface DevSeedResult {
  userId: string;
  applicationId: string;
  endpointId: string;
  apiKeyId: string;
  rawApiKey: string;
  signingSecret: string;
  encryptionKeyHex: string;
}

/**
 * Seed a development/test user, application, endpoint, and API key.
 * Refuses to execute when `NODE_ENV === 'production'`.
 */
export async function seedDevFixtures(
  pool: Pool,
  options: DevSeedOptions = {},
): Promise<DevSeedResult> {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('seedDevFixtures is forbidden in production');
  }

  const email = (options.email ?? 'dev@retryline.local').toLowerCase();
  const applicationName = options.applicationName ?? 'dev-app';
  const endpointUrl = options.endpointUrl ?? 'http://127.0.0.1:3005/webhook';
  const eventTypes = options.eventTypes ?? [];

  const generated = generateApiKey();
  const rawApiKey = options.rawApiKey ?? generated.rawKey;
  const keyPrefix = rawApiKey.slice(0, 12);
  const keyHash = crypto.createHash('sha256').update(rawApiKey, 'utf8').digest('hex');

  const userId = createId('usr');
  const applicationId = createId('app');
  const endpointId = createId('ep');
  const apiKeyId = createId('key');
  const signingSecret = options.signingSecret ?? generateEndpointSecret();
  const encryptionKeyHex =
    options.encryptionKeyHex ??
    process.env.SIGNING_KEY_ENCRYPTION_KEY ??
    crypto.randomBytes(32).toString('hex');
  const secretEncrypted =
    options.secretEncrypted ?? encryptSecret(signingSecret, parseEncryptionKey(encryptionKeyHex));

  const client = await pool.connect();
  try {
    await client.query('begin');

    const userRes = await client.query<{ id: string }>(
      `insert into users (id, email, password_hash)
       values ($1, $2, $3)
       on conflict (email) do update set email = excluded.email
       returning id`,
      [userId, email, 'dev-seed-not-for-login'],
    );
    const actualUserId = userRes.rows[0]!.id;

    const appRes = await client.query<{ id: string }>(
      `insert into applications (id, user_id, name)
       values ($1, $2, $3)
       on conflict (user_id, name) do update set name = excluded.name
       returning id`,
      [applicationId, actualUserId, applicationName],
    );
    const actualAppId = appRes.rows[0]!.id;

    await client.query(
      `insert into endpoints (id, application_id, url, event_types, status, secret_encrypted)
       values ($1, $2, $3, $4, 'active', $5)`,
      [endpointId, actualAppId, endpointUrl, eventTypes, secretEncrypted],
    );

    await client.query(
      `insert into api_keys (id, application_id, name, prefix, key_hash)
       values ($1, $2, $3, $4, $5)`,
      [apiKeyId, actualAppId, 'dev-seed-key', keyPrefix, keyHash],
    );

    await client.query('commit');

    return {
      userId: actualUserId,
      applicationId: actualAppId,
      endpointId,
      apiKeyId,
      rawApiKey,
      signingSecret,
      encryptionKeyHex,
    };
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally {
    client.release();
  }
}

async function main(): Promise<void> {
  const config = parseEnvConfig();
  if (config.NODE_ENV === 'production') {
    throw new Error('Refusing to run dev seed in production');
  }
  if (!config.DATABASE_URL_MIGRATOR) {
    throw new Error('DATABASE_URL_MIGRATOR is required for seeding');
  }
  const pool = createPool(config.DATABASE_URL_MIGRATOR, 2);
  try {
    const result = await seedDevFixtures(pool);
    console.log(
      JSON.stringify({
        userId: result.userId,
        applicationId: result.applicationId,
        endpointId: result.endpointId,
        apiKeyId: result.apiKeyId,
        apiKeyPrefix: result.rawApiKey.slice(0, 12),
      }),
    );
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(error);
    process.exit(1);
  });
}
