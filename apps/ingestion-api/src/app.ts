import express, { type Express } from 'express';
import { MetricsRegistry, errorBody, tryHandleOperationalRoute } from '@retryline/shared';

export interface IngestionAppDeps {
  checkReady: () => Promise<boolean>;
  metrics?: MetricsRegistry;
}

/** Create the ingestion-api Express application. */
export function createIngestionApp(deps: IngestionAppDeps): Express {
  const app = express();
  const metrics = deps.metrics ?? new MetricsRegistry();
  metrics.register('retryline_ingestion_up', 'Whether ingestion-api is running', 'gauge', 1);

  app.use((req, res, next) => {
    void tryHandleOperationalRoute(req, res, {
      service: 'ingestion-api',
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
