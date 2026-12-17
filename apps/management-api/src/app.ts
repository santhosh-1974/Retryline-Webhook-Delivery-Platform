import express, { type Express } from 'express';
import { MetricsRegistry, errorBody, tryHandleOperationalRoute } from '@retryline/shared';

export interface ManagementAppDeps {
  checkReady: () => Promise<boolean>;
  metrics?: MetricsRegistry;
}

/** Create the management-api Express application. */
export function createManagementApp(deps: ManagementAppDeps): Express {
  const app = express();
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

  app.use((_req, res) => {
    res.status(404).json(errorBody('not_found', 'Route not found'));
  });

  return app;
}
