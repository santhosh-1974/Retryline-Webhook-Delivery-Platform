import { z } from 'zod';

function strictBoolean(defaultValue: boolean) {
  return z
    .enum(['true', 'false'])
    .optional()
    .transform((value) => {
      if (value === undefined) return defaultValue;
      return value === 'true';
    });
}

function portSchema(defaultPort: number) {
  return z.coerce.number().int().min(1).max(65535).default(defaultPort);
}

const envSchema = z
  .object({
    APP_NAME: z.string().trim().min(1).default('Retryline'),
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    COOKIE_SECURE: strictBoolean(true),
    ALLOW_INSECURE_TARGETS: strictBoolean(false),
    INGESTION_API_PORT: portSchema(3001),
    MANAGEMENT_API_PORT: portSchema(3002),
    SCHEDULER_HEALTH_PORT: portSchema(3003),
    WORKER_HEALTH_PORT: portSchema(3004),
    TEST_RECEIVER_PORT: portSchema(3005),
    DATABASE_URL_MIGRATOR: z.string().min(1).optional(),
    DATABASE_URL_INGESTION: z.string().min(1).optional(),
    DATABASE_URL_MANAGEMENT: z.string().min(1).optional(),
    DATABASE_URL_SCHEDULER: z.string().min(1).optional(),
    DATABASE_URL_WORKER: z.string().min(1).optional(),
    DB_PASSWORD_INGESTION: z.string().optional(),
    DB_PASSWORD_MANAGEMENT: z.string().optional(),
    DB_PASSWORD_SCHEDULER: z.string().optional(),
    DB_PASSWORD_WORKER: z.string().optional(),
    REDIS_URL: z.string().min(1).optional(),
    SQS_ENDPOINT: z.string().min(1).optional(),
    SQS_REGION: z.string().min(1).default('ap-south-1'),
    SQS_QUEUE_URL: z.string().min(1).optional(),
    SIGNING_KEY_ENCRYPTION_KEY: z.string().min(1).optional(),
    APP_ORIGIN: z.string().min(1).optional(),
  })
  .superRefine((cfg, ctx) => {
    if (cfg.NODE_ENV === 'production' && !cfg.COOKIE_SECURE) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['COOKIE_SECURE'],
        message: 'COOKIE_SECURE must be true in production',
      });
    }
    if (cfg.NODE_ENV === 'production' && cfg.ALLOW_INSECURE_TARGETS) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['ALLOW_INSECURE_TARGETS'],
        message: 'ALLOW_INSECURE_TARGETS must not be enabled in production',
      });
    }
  });

export type EnvConfig = z.infer<typeof envSchema>;

/** Parse and validate environment variables, enforcing production safety guards. */
export function parseEnvConfig(env: NodeJS.ProcessEnv = process.env): EnvConfig {
  return envSchema.parse(env);
}
