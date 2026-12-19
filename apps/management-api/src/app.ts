import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import type { Pool } from '@retryline/db';
import {
  MetricsRegistry,
  createLogger,
  errorBody,
  tryHandleOperationalRoute,
  type Logger,
  type LoginRateLimiter,
} from '@retryline/shared';
import { createAppsRouter } from './routes-apps.js';
import { createAuthRouter } from './routes-auth.js';
import { createOriginCheckMiddleware } from './security.js';

export interface ManagementAppDeps {
  pool?: Pool | null;
  checkReady: () => Promise<boolean>;
  cookieSecure?: boolean;
  allowedOrigin?: string;
  encryptionKey?: Buffer | null;
  allowInsecureTargets?: boolean;
  loginRateLimiter?: LoginRateLimiter;
  metrics?: MetricsRegistry;
  logger?: Logger;
}

function isDatabaseUnavailableError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const err = error as { code?: unknown };
  const code = typeof err.code === 'string' ? err.code : '';
  return (
    code === 'ECONNREFUSED' ||
    code === 'ETIMEDOUT' ||
    code === 'ECONNRESET' ||
    code.startsWith('08') ||
    code === '57P01' ||
    code === '57P02' ||
    code === '57P03'
  );
}

/** Create the management-api Express application. */
export function createManagementApp(deps: ManagementAppDeps): Express {
  const app = express();
  const logger = deps.logger ?? createLogger('management-api');
  const metrics = deps.metrics ?? new MetricsRegistry();
  metrics.register('retryline_management_up', 'Whether management-api is running', 'gauge', 1);

  app.use((req, res, next) => {
    void tryHandleOperationalRoute(req, res, {
      service: 'management-api',
      checkReady: deps.checkReady,
      metrics,
    })
      .then((handled) => {
        if (!handled) next();
      })
      .catch(next);
  });

  app.use(express.json({ limit: '64kb' }));
  app.use('/api', createOriginCheckMiddleware(deps.allowedOrigin));

  app.use(
    '/api',
    createAuthRouter({
      pool: deps.pool ?? null,
      cookieSecure: deps.cookieSecure ?? true,
      loginRateLimiter: deps.loginRateLimiter,
    }),
  );

  app.use(
    '/api',
    createAppsRouter({
      pool: deps.pool ?? null,
      encryptionKey: deps.encryptionKey ?? null,
      allowInsecureTargets: deps.allowInsecureTargets ?? false,
    }),
  );

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const bodyErr = err as { type?: string; status?: number };
    if (bodyErr?.type === 'entity.parse.failed' || bodyErr?.status === 400) {
      res.status(400).json(errorBody('invalid_json', 'Malformed JSON request body'));
      return;
    }
    if (isDatabaseUnavailableError(err)) {
      res.status(503).json(errorBody('service_unavailable', 'Database unavailable'));
      return;
    }
    logger.error('unhandled management-api error', {
      error: err instanceof Error ? err.message : String(err),
    });
    res.status(500).json(errorBody('internal_error', 'Internal server error'));
  });

  app.use((_req, res) => {
    res.status(404).json(errorBody('not_found', 'Route not found'));
  });

  return app;
}
