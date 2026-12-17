import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import type { Pool } from '@retryline/db';
import {
  MAX_EVENT_BODY_BYTES,
  MetricsRegistry,
  computeRequestHash,
  createEventBodySchema,
  createId,
  createLogger,
  errorBody,
  formatOutboundPayload,
  hashApiKey,
  tryHandleOperationalRoute,
  type IngestionRateLimiter,
  type Logger,
} from '@retryline/shared';

export interface IngestionAppDeps {
  pool: Pool | null;
  checkReady: () => Promise<boolean>;
  rateLimiter?: IngestionRateLimiter;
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

function extractBearerToken(headerValue: string | undefined): string | null {
  if (!headerValue) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(headerValue.trim());
  return match?.[1] ?? null;
}

async function authenticateApiKey(
  pool: Pool,
  rawHeader: string | undefined,
): Promise<{ apiKeyId: string; applicationId: string } | null> {
  const token = extractBearerToken(rawHeader);
  if (!token) return null;

  const keyHash = hashApiKey(token);
  const result = await pool.query<{ id: string; application_id: string }>(
    `select id, application_id
     from api_keys
     where key_hash = $1 and revoked_at is null
     limit 1`,
    [keyHash],
  );

  const row = result.rows[0];
  if (!row) return null;

  await pool.query('update api_keys set last_used_at = now() where id = $1', [row.id]);
  return { apiKeyId: row.id, applicationId: row.application_id };
}

/** Create the ingestion-api Express application. */
export function createIngestionApp(deps: IngestionAppDeps): Express {
  const app = express();
  const logger = deps.logger ?? createLogger('ingestion-api');
  const metrics = deps.metrics ?? new MetricsRegistry();
  metrics.register('retryline_ingestion_up', 'Whether ingestion-api is running', 'gauge', 1);
  metrics.register('retryline_events_accepted_total', 'Total accepted events', 'counter', 0);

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

  app.use(express.json({ limit: MAX_EVENT_BODY_BYTES }));

  app.post('/v1/events', (req, res, next) => {
    void (async () => {
      if (!deps.pool) {
        res.status(503).json(errorBody('service_unavailable', 'Database unavailable'));
        return;
      }

      const auth = await authenticateApiKey(deps.pool, req.header('authorization'));
      if (!auth) {
        res.status(401).json(errorBody('unauthorized', 'Invalid or missing API key'));
        return;
      }

      if (deps.rateLimiter) {
        const decision = await deps.rateLimiter.checkIngestionLimit(auth.applicationId);
        if (!decision.allowed) {
          res.setHeader('Retry-After', String(decision.retryAfterSeconds));
          res.status(429).json(errorBody('rate_limited', 'Rate limit exceeded'));
          return;
        }
      }

      const idempotencyKey = req.header('idempotency-key');
      if (!idempotencyKey || idempotencyKey.length < 1 || idempotencyKey.length > 255) {
        res
          .status(400)
          .json(
            errorBody(
              'invalid_idempotency_key',
              'Idempotency-Key header is required and must be 1 to 255 characters',
            ),
          );
        return;
      }

      const parsed = createEventBodySchema.safeParse(req.body);
      if (!parsed.success) {
        res
          .status(400)
          .json(
            errorBody(
              'invalid_request',
              parsed.error.issues
                .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
                .join('; '),
            ),
          );
        return;
      }

      const { type, data, orderingKey } = parsed.data;
      const eventId = createId('evt');
      const createdAt = new Date();
      const createdAtIso = createdAt.toISOString();
      const payloadText = formatOutboundPayload(eventId, type, createdAtIso, data);
      const requestHash = computeRequestHash({ type, data, orderingKey: orderingKey ?? null });

      const client = await deps.pool.connect();
      try {
        await client.query('begin');

        const insertEventRes = await client.query<{ id: string }>(
          `insert into events (
             id, application_id, type, payload_text, request_hash, idempotency_key, ordering_key, created_at
           ) values ($1, $2, $3, $4, $5, $6, $7, $8)
           on conflict (application_id, idempotency_key) do nothing
           returning id`,
          [
            eventId,
            auth.applicationId,
            type,
            payloadText,
            requestHash,
            idempotencyKey,
            orderingKey ?? null,
            createdAt,
          ],
        );

        if (insertEventRes.rows.length === 0) {
          const existingRes = await client.query<{ id: string; request_hash: string }>(
            `select id, request_hash
             from events
             where application_id = $1 and idempotency_key = $2`,
            [auth.applicationId, idempotencyKey],
          );
          const existing = existingRes.rows[0];
          if (!existing) {
            await client.query('rollback');
            res
              .status(409)
              .json(errorBody('idempotency_conflict', 'Conflicting idempotency state'));
            return;
          }
          if (existing.request_hash !== requestHash) {
            await client.query('rollback');
            res
              .status(409)
              .json(
                errorBody(
                  'idempotency_conflict',
                  'Idempotency-Key already used with a different request body',
                ),
              );
            return;
          }

          const countRes = await client.query<{ cnt: number }>(
            `select count(*)::int as cnt from deliveries where event_id = $1`,
            [existing.id],
          );
          await client.query('commit');
          res.status(202).json({
            id: existing.id,
            deliveries: countRes.rows[0]?.cnt ?? 0,
          });
          return;
        }

        const endpointsResult = await client.query<{ id: string }>(
          `select id
           from endpoints
           where application_id = $1
             and status != 'disabled'
             and (cardinality(event_types) = 0 or $2 = any(event_types))
           order by id asc`,
          [auth.applicationId, type],
        );

        let deliveryCount = 0;
        for (const endpoint of endpointsResult.rows) {
          let seq: string | null = null;
          if (orderingKey) {
            const seqResult = await client.query<{ seq: string }>(
              `insert into ordering_streams (endpoint_id, ordering_key, next_seq)
               values ($1, $2, 2)
               on conflict (endpoint_id, ordering_key)
               do update set next_seq = ordering_streams.next_seq + 1
               returning (next_seq - 1)::text as seq`,
              [endpoint.id, orderingKey],
            );
            seq = seqResult.rows[0]?.seq ?? '1';
          }

          const deliveryId = createId('del');
          await client.query(
            `insert into deliveries (
               id, application_id, event_id, endpoint_id, ordering_key, seq, status
             ) values ($1, $2, $3, $4, $5, $6, 'pending')`,
            [deliveryId, auth.applicationId, eventId, endpoint.id, orderingKey ?? null, seq],
          );
          deliveryCount += 1;
        }

        await client.query('commit');
        metrics.inc('retryline_events_accepted_total');
        logger.info('event accepted', {
          eventId,
          applicationId: auth.applicationId,
          deliveryCount,
        });
        res.status(202).json({ id: eventId, deliveries: deliveryCount });
      } catch (error) {
        await client.query('rollback');
        throw error;
      } finally {
        client.release();
      }
    })().catch(next);
  });

  app.get('/v1/events/:id', (req, res, next) => {
    void (async () => {
      if (!deps.pool) {
        res.status(503).json(errorBody('service_unavailable', 'Database unavailable'));
        return;
      }

      const auth = await authenticateApiKey(deps.pool, req.header('authorization'));
      if (!auth) {
        res.status(401).json(errorBody('unauthorized', 'Invalid or missing API key'));
        return;
      }

      if (deps.rateLimiter) {
        const decision = await deps.rateLimiter.checkIngestionLimit(auth.applicationId);
        if (!decision.allowed) {
          res.setHeader('Retry-After', String(decision.retryAfterSeconds));
          res.status(429).json(errorBody('rate_limited', 'Rate limit exceeded'));
          return;
        }
      }

      const eventResult = await deps.pool.query<{
        id: string;
        type: string;
        ordering_key: string | null;
        created_at: Date;
      }>(
        `select id, type, ordering_key, created_at
         from events
         where id = $1 and application_id = $2`,
        [req.params.id, auth.applicationId],
      );

      const event = eventResult.rows[0];
      if (!event) {
        res.status(404).json(errorBody('not_found', 'Event not found'));
        return;
      }

      const deliveriesResult = await deps.pool.query<{
        id: string;
        endpoint_id: string;
        status: string;
        attempt_count: number;
        created_at: Date;
        completed_at: Date | null;
      }>(
        `select id, endpoint_id, status, attempt_count, created_at, completed_at
         from deliveries
         where event_id = $1
         order by created_at asc, id asc`,
        [event.id],
      );

      res.status(200).json({
        id: event.id,
        type: event.type,
        orderingKey: event.ordering_key,
        createdAt: event.created_at.toISOString(),
        deliveries: deliveriesResult.rows.map((row) => ({
          id: row.id,
          endpointId: row.endpoint_id,
          status: row.status,
          attemptCount: row.attempt_count,
          createdAt: row.created_at.toISOString(),
          completedAt: row.completed_at ? row.completed_at.toISOString() : null,
        })),
      });
    })().catch(next);
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const bodyErr = err as { type?: string; status?: number; message?: string };
    if (bodyErr?.type === 'entity.too.large' || bodyErr?.status === 413) {
      res.status(413).json(errorBody('payload_too_large', 'Request body exceeds 256 KB limit'));
      return;
    }
    if (bodyErr?.type === 'entity.parse.failed' || bodyErr?.status === 400) {
      res.status(400).json(errorBody('invalid_json', 'Malformed JSON request body'));
      return;
    }
    if (isDatabaseUnavailableError(err)) {
      res.status(503).json(errorBody('service_unavailable', 'Database unavailable'));
      return;
    }
    logger.error('unhandled ingestion-api error', {
      error: err instanceof Error ? err.message : String(err),
    });
    res.status(500).json(errorBody('internal_error', 'Internal server error'));
  });

  app.use((_req, res) => {
    res.status(404).json(errorBody('not_found', 'Route not found'));
  });

  return app;
}
