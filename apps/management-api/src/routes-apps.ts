import { Router, type Response } from 'express';
import { z } from 'zod';
import type { Pool } from '@retryline/db';
import {
  EVENT_TYPE_REGEX,
  SsrfBlockedError,
  createId,
  encryptSecret,
  errorBody,
  generateApiKey,
  generateEndpointSecret,
  validateEndpointUrl,
} from '@retryline/shared';
import { PAGE_SIZE, decodeCursor, encodeCursor } from './cursor.js';
import { createRequireAuth, type AuthenticatedRequest } from './routes-auth.js';

export interface AppsRouterDeps {
  pool: Pool | null;
  encryptionKey: Buffer | null;
  allowInsecureTargets: boolean;
}

const appNameSchema = z.object({
  name: z.string().trim().min(1).max(60),
});

const keyNameSchema = z.object({
  name: z.string().trim().min(1).max(60),
});

const eventTypeItemSchema = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(EVENT_TYPE_REGEX, 'Event type must match ^[a-z0-9_.-]+$');

const endpointCreateSchema = z.object({
  url: z.string().trim().min(1).max(2048),
  eventTypes: z.array(eventTypeItemSchema).max(50).default([]),
});

const endpointPatchSchema = z
  .object({
    url: z.string().trim().min(1).max(2048).optional(),
    eventTypes: z.array(eventTypeItemSchema).max(50).optional(),
  })
  .refine((v) => v.url !== undefined || v.eventTypes !== undefined, {
    message: 'At least one field must be provided',
  });

const deliveryStatusFilterSchema = z.enum([
  'pending',
  'queued',
  'delivering',
  'succeeded',
  'dead',
  'skipped',
]);

async function assertAppOwned(
  pool: Pool,
  rawAppId: string | string[] | undefined,
  userId: string,
): Promise<{ id: string; name: string; created_at: Date } | null> {
  const appId = Array.isArray(rawAppId) ? rawAppId[0] : rawAppId;
  if (!appId) return null;
  const res = await pool.query<{ id: string; name: string; created_at: Date }>(
    `select id, name, created_at
     from applications
     where id = $1 and user_id = $2
     limit 1`,
    [appId, userId],
  );
  return res.rows[0] ?? null;
}

function sendZodError(res: Response, error: z.ZodError): void {
  res
    .status(400)
    .json(
      errorBody(
        'invalid_request',
        error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
      ),
    );
}

export function createAppsRouter(deps: AppsRouterDeps): Router {
  const router = Router();
  const requireAuth = createRequireAuth(deps.pool);

  router.use(requireAuth);

  router.get('/apps', (req: AuthenticatedRequest, res, next) => {
    void (async () => {
      const pool = deps.pool!;
      const userId = req.user!.id;
      const cursor = decodeCursor(
        typeof req.query.cursor === 'string' ? req.query.cursor : undefined,
      );

      const rowsRes = cursor
        ? await pool.query<{ id: string; name: string; created_at: Date }>(
            `select id, name, created_at
             from applications
             where user_id = $1
               and (created_at, id) < ($2, $3)
             order by created_at desc, id desc
             limit $4`,
            [userId, cursor.createdAt, cursor.id, PAGE_SIZE + 1],
          )
        : await pool.query<{ id: string; name: string; created_at: Date }>(
            `select id, name, created_at
             from applications
             where user_id = $1
             order by created_at desc, id desc
             limit $2`,
            [userId, PAGE_SIZE + 1],
          );

      const hasMore = rowsRes.rows.length > PAGE_SIZE;
      const slice = hasMore ? rowsRes.rows.slice(0, PAGE_SIZE) : rowsRes.rows;
      const last = slice[slice.length - 1];

      res.status(200).json({
        items: slice.map((r) => ({
          id: r.id,
          name: r.name,
          createdAt: r.created_at.toISOString(),
        })),
        nextCursor: hasMore && last ? encodeCursor(last.created_at, last.id) : null,
      });
    })().catch(next);
  });

  router.post('/apps', (req: AuthenticatedRequest, res, next) => {
    void (async () => {
      const pool = deps.pool!;
      const userId = req.user!.id;
      const parsed = appNameSchema.safeParse(req.body);
      if (!parsed.success) {
        sendZodError(res, parsed.error);
        return;
      }

      const countRes = await pool.query<{ cnt: number }>(
        `select count(*)::int as cnt from applications where user_id = $1`,
        [userId],
      );
      if ((countRes.rows[0]?.cnt ?? 0) >= 20) {
        res.status(400).json(errorBody('limit_reached', 'Maximum 20 applications per user'));
        return;
      }

      const appId = createId('app');
      try {
        const insertRes = await pool.query<{ id: string; name: string; created_at: Date }>(
          `insert into applications (id, user_id, name)
           values ($1, $2, $3)
           returning id, name, created_at`,
          [appId, userId, parsed.data.name],
        );
        const created = insertRes.rows[0]!;
        res.status(201).json({
          id: created.id,
          name: created.name,
          createdAt: created.created_at.toISOString(),
        });
      } catch (error) {
        const pgErr = error as { code?: string };
        if (pgErr.code === '23505') {
          res
            .status(409)
            .json(errorBody('duplicate_name', 'An application with that name already exists'));
          return;
        }
        throw error;
      }
    })().catch(next);
  });

  router.get('/apps/:appId', (req: AuthenticatedRequest, res, next) => {
    void (async () => {
      const app = await assertAppOwned(deps.pool!, req.params.appId!, req.user!.id);
      if (!app) {
        res.status(404).json(errorBody('not_found', 'Application not found'));
        return;
      }
      res.status(200).json({
        id: app.id,
        name: app.name,
        createdAt: app.created_at.toISOString(),
      });
    })().catch(next);
  });

  router.patch('/apps/:appId', (req: AuthenticatedRequest, res, next) => {
    void (async () => {
      const parsed = appNameSchema.safeParse(req.body);
      if (!parsed.success) {
        sendZodError(res, parsed.error);
        return;
      }
      try {
        const updated = await deps.pool!.query<{ id: string; name: string; created_at: Date }>(
          `update applications
           set name = $3
           where id = $1 and user_id = $2
           returning id, name, created_at`,
          [req.params.appId, req.user!.id, parsed.data.name],
        );
        const row = updated.rows[0];
        if (!row) {
          res.status(404).json(errorBody('not_found', 'Application not found'));
          return;
        }
        res.status(200).json({
          id: row.id,
          name: row.name,
          createdAt: row.created_at.toISOString(),
        });
      } catch (error) {
        const pgErr = error as { code?: string };
        if (pgErr.code === '23505') {
          res
            .status(409)
            .json(errorBody('duplicate_name', 'An application with that name already exists'));
          return;
        }
        throw error;
      }
    })().catch(next);
  });

  router.delete('/apps/:appId', (req: AuthenticatedRequest, res, next) => {
    void (async () => {
      const delRes = await deps.pool!.query<{ id: string }>(
        `delete from applications where id = $1 and user_id = $2 returning id`,
        [req.params.appId, req.user!.id],
      );
      if (delRes.rows.length === 0) {
        res.status(404).json(errorBody('not_found', 'Application not found'));
        return;
      }
      res.status(200).json({ ok: true });
    })().catch(next);
  });

  router.get('/apps/:appId/overview', (req: AuthenticatedRequest, res, next) => {
    void (async () => {
      const pool = deps.pool!;
      const app = await assertAppOwned(pool, req.params.appId!, req.user!.id);
      if (!app) {
        res.status(404).json(errorBody('not_found', 'Application not found'));
        return;
      }

      const countsRes = await pool.query<{
        accepted_24h: number;
        succeeded_24h: number;
        dead_24h: number;
        retrying_now: number;
        total_events: number;
        total_endpoints: number;
        total_keys: number;
      }>(
        `select
           (select count(*)::int from events where application_id = $1 and created_at >= now() - interval '24 hours') as accepted_24h,
           (select count(*)::int from deliveries where application_id = $1 and status = 'succeeded' and completed_at >= now() - interval '24 hours') as succeeded_24h,
           (select count(*)::int from deliveries where application_id = $1 and status = 'dead' and completed_at >= now() - interval '24 hours') as dead_24h,
           (select count(*)::int from deliveries where application_id = $1 and status in ('pending', 'queued', 'delivering') and attempt_count > 0) as retrying_now,
           (select count(*)::int from events where application_id = $1) as total_events,
           (select count(*)::int from endpoints where application_id = $1) as total_endpoints,
           (select count(*)::int from api_keys where application_id = $1 and revoked_at is null) as total_keys`,
        [app.id],
      );

      const c = countsRes.rows[0]!;
      res.status(200).json({
        accepted: c.accepted_24h,
        succeeded: c.succeeded_24h,
        retrying: c.retrying_now,
        dead: c.dead_24h,
        hasEvents: c.total_events > 0,
        hasEndpoints: c.total_endpoints > 0,
        hasApiKeys: c.total_keys > 0,
      });
    })().catch(next);
  });

  // API keys
  router.get('/apps/:appId/keys', (req: AuthenticatedRequest, res, next) => {
    void (async () => {
      const pool = deps.pool!;
      const app = await assertAppOwned(pool, req.params.appId!, req.user!.id);
      if (!app) {
        res.status(404).json(errorBody('not_found', 'Application not found'));
        return;
      }

      const rowsRes = await pool.query<{
        id: string;
        name: string;
        prefix: string;
        last_used_at: Date | null;
        revoked_at: Date | null;
        created_at: Date;
      }>(
        `select id, name, prefix, last_used_at, revoked_at, created_at
         from api_keys
         where application_id = $1
         order by created_at desc, id desc`,
        [app.id],
      );

      res.status(200).json({
        items: rowsRes.rows.map((r) => ({
          id: r.id,
          name: r.name,
          prefix: r.prefix,
          lastUsedAt: r.last_used_at ? r.last_used_at.toISOString() : null,
          revokedAt: r.revoked_at ? r.revoked_at.toISOString() : null,
          createdAt: r.created_at.toISOString(),
        })),
      });
    })().catch(next);
  });

  router.post('/apps/:appId/keys', (req: AuthenticatedRequest, res, next) => {
    void (async () => {
      const pool = deps.pool!;
      const app = await assertAppOwned(pool, req.params.appId!, req.user!.id);
      if (!app) {
        res.status(404).json(errorBody('not_found', 'Application not found'));
        return;
      }

      const parsed = keyNameSchema.safeParse(req.body);
      if (!parsed.success) {
        sendZodError(res, parsed.error);
        return;
      }

      const keyId = createId('key');
      const generated = generateApiKey();
      const insertRes = await pool.query<{
        id: string;
        name: string;
        prefix: string;
        created_at: Date;
      }>(
        `insert into api_keys (id, application_id, name, prefix, key_hash)
         values ($1, $2, $3, $4, $5)
         returning id, name, prefix, created_at`,
        [keyId, app.id, parsed.data.name, generated.prefix, generated.keyHash],
      );
      const created = insertRes.rows[0]!;
      res.status(201).json({
        id: created.id,
        name: created.name,
        prefix: created.prefix,
        createdAt: created.created_at.toISOString(),
        rawKey: generated.rawKey,
      });
    })().catch(next);
  });

  router.delete('/apps/:appId/keys/:id', (req: AuthenticatedRequest, res, next) => {
    void (async () => {
      const pool = deps.pool!;
      const app = await assertAppOwned(pool, req.params.appId!, req.user!.id);
      if (!app) {
        res.status(404).json(errorBody('not_found', 'Application not found'));
        return;
      }

      const revokeRes = await pool.query<{ id: string }>(
        `update api_keys
         set revoked_at = coalesce(revoked_at, now())
         where id = $1 and application_id = $2
         returning id`,
        [req.params.id, app.id],
      );
      if (revokeRes.rows.length === 0) {
        res.status(404).json(errorBody('not_found', 'API key not found'));
        return;
      }
      res.status(200).json({ ok: true });
    })().catch(next);
  });

  // Endpoints
  router.get('/apps/:appId/endpoints', (req: AuthenticatedRequest, res, next) => {
    void (async () => {
      const pool = deps.pool!;
      const app = await assertAppOwned(pool, req.params.appId!, req.user!.id);
      if (!app) {
        res.status(404).json(errorBody('not_found', 'Application not found'));
        return;
      }

      const rowsRes = await pool.query<{
        id: string;
        url: string;
        event_types: string[];
        status: string;
        disabled_reason: string | null;
        breaker_state: string;
        open_until: Date | null;
        created_at: Date;
        last_result: string | null;
        last_status_code: number | null;
        last_finished_at: Date | null;
      }>(
        `select
           ep.id,
           ep.url,
           ep.event_types,
           ep.status,
           ep.disabled_reason,
           ep.breaker_state,
           ep.open_until,
           ep.created_at,
           la.result as last_result,
           la.status_code as last_status_code,
           la.finished_at as last_finished_at
         from endpoints ep
         left join lateral (
           select da.result, da.status_code, da.finished_at
           from deliveries d
           join delivery_attempts da on da.delivery_id = d.id
           where d.endpoint_id = ep.id
             and da.finished_at is not null
           order by da.finished_at desc, da.id desc
           limit 1
         ) la on true
         where ep.application_id = $1
         order by ep.created_at desc, ep.id desc`,
        [app.id],
      );

      res.status(200).json({
        items: rowsRes.rows.map((r) => ({
          id: r.id,
          url: r.url,
          eventTypes: r.event_types,
          status: r.status,
          disabledReason: r.disabled_reason,
          breakerState: r.breaker_state,
          openUntil: r.open_until ? r.open_until.toISOString() : null,
          createdAt: r.created_at.toISOString(),
          lastResult: r.last_result
            ? {
                result: r.last_result,
                statusCode: r.last_status_code,
                finishedAt: r.last_finished_at!.toISOString(),
              }
            : null,
        })),
      });
    })().catch(next);
  });

  router.post('/apps/:appId/endpoints', (req: AuthenticatedRequest, res, next) => {
    void (async () => {
      const pool = deps.pool!;
      const app = await assertAppOwned(pool, req.params.appId!, req.user!.id);
      if (!app) {
        res.status(404).json(errorBody('not_found', 'Application not found'));
        return;
      }
      if (!deps.encryptionKey) {
        res
          .status(503)
          .json(errorBody('service_unavailable', 'Signing encryption key is not configured'));
        return;
      }

      const parsed = endpointCreateSchema.safeParse(req.body);
      if (!parsed.success) {
        sendZodError(res, parsed.error);
        return;
      }

      try {
        validateEndpointUrl(parsed.data.url, deps.allowInsecureTargets);
      } catch (error) {
        if (error instanceof SsrfBlockedError) {
          res
            .status(400)
            .json(
              errorBody(
                'unsafe_url',
                'Use a public HTTPS address. Private and local addresses are blocked.',
              ),
            );
          return;
        }
        throw error;
      }

      const countRes = await pool.query<{ cnt: number }>(
        `select count(*)::int as cnt from endpoints where application_id = $1`,
        [app.id],
      );
      if ((countRes.rows[0]?.cnt ?? 0) >= 20) {
        res.status(400).json(errorBody('limit_reached', 'Maximum 20 endpoints per application'));
        return;
      }

      const endpointId = createId('ep');
      const secret = generateEndpointSecret();
      const secretEncrypted = encryptSecret(secret, deps.encryptionKey);

      const insertRes = await pool.query<{
        id: string;
        url: string;
        event_types: string[];
        status: string;
        breaker_state: string;
        created_at: Date;
      }>(
        `insert into endpoints (id, application_id, url, event_types, secret_encrypted)
         values ($1, $2, $3, $4, $5)
         returning id, url, event_types, status, breaker_state, created_at`,
        [endpointId, app.id, parsed.data.url, parsed.data.eventTypes, secretEncrypted],
      );

      const created = insertRes.rows[0]!;
      res.status(201).json({
        id: created.id,
        url: created.url,
        eventTypes: created.event_types,
        status: created.status,
        breakerState: created.breaker_state,
        createdAt: created.created_at.toISOString(),
        secret,
      });
    })().catch(next);
  });

  router.get('/apps/:appId/endpoints/:id', (req: AuthenticatedRequest, res, next) => {
    void (async () => {
      const pool = deps.pool!;
      const app = await assertAppOwned(pool, req.params.appId!, req.user!.id);
      if (!app) {
        res.status(404).json(errorBody('not_found', 'Application not found'));
        return;
      }

      const epRes = await pool.query<{
        id: string;
        url: string;
        event_types: string[];
        status: string;
        disabled_reason: string | null;
        breaker_state: string;
        consecutive_failures: number;
        open_until: Date | null;
        current_limit: number;
        previous_secret_expires_at: Date | null;
        created_at: Date;
      }>(
        `select id, url, event_types, status, disabled_reason, breaker_state,
                consecutive_failures, open_until, current_limit,
                previous_secret_expires_at, created_at
         from endpoints
         where id = $1 and application_id = $2
         limit 1`,
        [req.params.id, app.id],
      );

      const ep = epRes.rows[0];
      if (!ep) {
        res.status(404).json(errorBody('not_found', 'Endpoint not found'));
        return;
      }

      res.status(200).json({
        id: ep.id,
        url: ep.url,
        eventTypes: ep.event_types,
        status: ep.status,
        disabledReason: ep.disabled_reason,
        breakerState: ep.breaker_state,
        consecutiveFailures: ep.consecutive_failures,
        openUntil: ep.open_until ? ep.open_until.toISOString() : null,
        currentLimit: ep.current_limit,
        previousSecretExpiresAt: ep.previous_secret_expires_at
          ? ep.previous_secret_expires_at.toISOString()
          : null,
        createdAt: ep.created_at.toISOString(),
      });
    })().catch(next);
  });

  router.patch('/apps/:appId/endpoints/:id', (req: AuthenticatedRequest, res, next) => {
    void (async () => {
      const pool = deps.pool!;
      const app = await assertAppOwned(pool, req.params.appId!, req.user!.id);
      if (!app) {
        res.status(404).json(errorBody('not_found', 'Application not found'));
        return;
      }

      const parsed = endpointPatchSchema.safeParse(req.body);
      if (!parsed.success) {
        sendZodError(res, parsed.error);
        return;
      }

      if (parsed.data.url !== undefined) {
        try {
          validateEndpointUrl(parsed.data.url, deps.allowInsecureTargets);
        } catch (error) {
          if (error instanceof SsrfBlockedError) {
            res
              .status(400)
              .json(
                errorBody(
                  'unsafe_url',
                  'Use a public HTTPS address. Private and local addresses are blocked.',
                ),
              );
            return;
          }
          throw error;
        }
      }

      const updateRes = await pool.query<{
        id: string;
        url: string;
        event_types: string[];
        status: string;
      }>(
        `update endpoints
         set url = coalesce($3, url),
             event_types = coalesce($4, event_types)
         where id = $1 and application_id = $2
         returning id, url, event_types, status`,
        [req.params.id, app.id, parsed.data.url ?? null, parsed.data.eventTypes ?? null],
      );
      const updated = updateRes.rows[0];
      if (!updated) {
        res.status(404).json(errorBody('not_found', 'Endpoint not found'));
        return;
      }
      res.status(200).json({
        id: updated.id,
        url: updated.url,
        eventTypes: updated.event_types,
        status: updated.status,
      });
    })().catch(next);
  });

  router.delete('/apps/:appId/endpoints/:id', (req: AuthenticatedRequest, res, next) => {
    void (async () => {
      const pool = deps.pool!;
      const app = await assertAppOwned(pool, req.params.appId!, req.user!.id);
      if (!app) {
        res.status(404).json(errorBody('not_found', 'Application not found'));
        return;
      }
      const delRes = await pool.query<{ id: string }>(
        `delete from endpoints where id = $1 and application_id = $2 returning id`,
        [req.params.id, app.id],
      );
      if (delRes.rows.length === 0) {
        res.status(404).json(errorBody('not_found', 'Endpoint not found'));
        return;
      }
      res.status(200).json({ ok: true });
    })().catch(next);
  });

  router.post('/apps/:appId/endpoints/:id/pause', (req: AuthenticatedRequest, res, next) => {
    void (async () => {
      const pool = deps.pool!;
      const app = await assertAppOwned(pool, req.params.appId!, req.user!.id);
      if (!app) {
        res.status(404).json(errorBody('not_found', 'Application not found'));
        return;
      }
      const up = await pool.query<{ id: string; status: string }>(
        `update endpoints set status = 'paused' where id = $1 and application_id = $2 returning id, status`,
        [req.params.id, app.id],
      );
      if (!up.rows[0]) {
        res.status(404).json(errorBody('not_found', 'Endpoint not found'));
        return;
      }
      res.status(200).json(up.rows[0]);
    })().catch(next);
  });

  router.post('/apps/:appId/endpoints/:id/resume', (req: AuthenticatedRequest, res, next) => {
    void (async () => {
      const pool = deps.pool!;
      const app = await assertAppOwned(pool, req.params.appId!, req.user!.id);
      if (!app) {
        res.status(404).json(errorBody('not_found', 'Application not found'));
        return;
      }
      const up = await pool.query<{ id: string; status: string }>(
        `update endpoints
         set status = 'active',
             disabled_reason = null,
             breaker_state = 'closed',
             consecutive_failures = 0,
             open_until = null,
             cooldown_seconds = 30,
             current_limit = 5
         where id = $1 and application_id = $2
         returning id, status`,
        [req.params.id, app.id],
      );
      if (!up.rows[0]) {
        res.status(404).json(errorBody('not_found', 'Endpoint not found'));
        return;
      }
      res.status(200).json(up.rows[0]);
    })().catch(next);
  });

  router.post(
    '/apps/:appId/endpoints/:id/rotate-secret',
    (req: AuthenticatedRequest, res, next) => {
      void (async () => {
        const pool = deps.pool!;
        const app = await assertAppOwned(pool, req.params.appId!, req.user!.id);
        if (!app) {
          res.status(404).json(errorBody('not_found', 'Application not found'));
          return;
        }
        if (!deps.encryptionKey) {
          res
            .status(503)
            .json(errorBody('service_unavailable', 'Signing encryption key is not configured'));
          return;
        }

        const secret = generateEndpointSecret();
        const encrypted = encryptSecret(secret, deps.encryptionKey);
        const up = await pool.query<{ id: string; previous_secret_expires_at: Date }>(
          `update endpoints
         set previous_secret_encrypted = secret_encrypted,
             previous_secret_expires_at = now() + interval '24 hours',
             secret_encrypted = $3
         where id = $1 and application_id = $2
         returning id, previous_secret_expires_at`,
          [req.params.id, app.id, encrypted],
        );
        const row = up.rows[0];
        if (!row) {
          res.status(404).json(errorBody('not_found', 'Endpoint not found'));
          return;
        }
        res.status(200).json({
          id: row.id,
          secret,
          previousSecretExpiresAt: row.previous_secret_expires_at.toISOString(),
        });
      })().catch(next);
    },
  );

  // Events
  router.get('/apps/:appId/events', (req: AuthenticatedRequest, res, next) => {
    void (async () => {
      const pool = deps.pool!;
      const app = await assertAppOwned(pool, req.params.appId!, req.user!.id);
      if (!app) {
        res.status(404).json(errorBody('not_found', 'Application not found'));
        return;
      }

      const typeFilter =
        typeof req.query.type === 'string' && req.query.type ? req.query.type : null;
      const cursor = decodeCursor(
        typeof req.query.cursor === 'string' ? req.query.cursor : undefined,
      );

      const conditions = ['application_id = $1'];
      const params: unknown[] = [app.id];
      if (typeFilter) {
        params.push(typeFilter);
        conditions.push(`type = $${params.length}`);
      }
      if (cursor) {
        params.push(cursor.createdAt, cursor.id);
        conditions.push(`(created_at, id) < ($${params.length - 1}, $${params.length})`);
      }
      params.push(PAGE_SIZE + 1);

      const rowsRes = await pool.query<{
        id: string;
        type: string;
        ordering_key: string | null;
        created_at: Date;
      }>(
        `select id, type, ordering_key, created_at
         from events
         where ${conditions.join(' and ')}
         order by created_at desc, id desc
         limit $${params.length}`,
        params,
      );

      const hasMore = rowsRes.rows.length > PAGE_SIZE;
      const slice = hasMore ? rowsRes.rows.slice(0, PAGE_SIZE) : rowsRes.rows;
      const last = slice[slice.length - 1];

      res.status(200).json({
        items: slice.map((r) => ({
          id: r.id,
          type: r.type,
          orderingKey: r.ordering_key,
          createdAt: r.created_at.toISOString(),
        })),
        nextCursor: hasMore && last ? encodeCursor(last.created_at, last.id) : null,
      });
    })().catch(next);
  });

  router.get('/apps/:appId/events/:eventId', (req: AuthenticatedRequest, res, next) => {
    void (async () => {
      const pool = deps.pool!;
      const app = await assertAppOwned(pool, req.params.appId!, req.user!.id);
      if (!app) {
        res.status(404).json(errorBody('not_found', 'Application not found'));
        return;
      }

      const evRes = await pool.query<{
        id: string;
        type: string;
        payload_text: string;
        ordering_key: string | null;
        created_at: Date;
      }>(
        `select id, type, payload_text, ordering_key, created_at
         from events
         where id = $1 and application_id = $2
         limit 1`,
        [req.params.eventId, app.id],
      );
      const ev = evRes.rows[0];
      if (!ev) {
        res.status(404).json(errorBody('not_found', 'Event not found'));
        return;
      }

      const delRes = await pool.query<{
        id: string;
        endpoint_id: string;
        endpoint_url: string;
        status: string;
        attempt_count: number;
        created_at: Date;
        completed_at: Date | null;
      }>(
        `select d.id, d.endpoint_id, ep.url as endpoint_url, d.status, d.attempt_count, d.created_at, d.completed_at
         from deliveries d
         join endpoints ep on ep.id = d.endpoint_id
         where d.event_id = $1
         order by d.created_at asc, d.id asc`,
        [ev.id],
      );

      res.status(200).json({
        id: ev.id,
        type: ev.type,
        payloadText: ev.payload_text,
        orderingKey: ev.ordering_key,
        createdAt: ev.created_at.toISOString(),
        deliveries: delRes.rows.map((d) => ({
          id: d.id,
          endpointId: d.endpoint_id,
          endpointUrl: d.endpoint_url,
          status: d.status,
          attemptCount: d.attempt_count,
          createdAt: d.created_at.toISOString(),
          completedAt: d.completed_at ? d.completed_at.toISOString() : null,
        })),
      });
    })().catch(next);
  });

  // Deliveries
  router.get('/apps/:appId/deliveries', (req: AuthenticatedRequest, res, next) => {
    void (async () => {
      const pool = deps.pool!;
      const app = await assertAppOwned(pool, req.params.appId!, req.user!.id);
      if (!app) {
        res.status(404).json(errorBody('not_found', 'Application not found'));
        return;
      }

      let statusFilter: string | null = null;
      if (typeof req.query.status === 'string' && req.query.status !== '') {
        const statusParsed = deliveryStatusFilterSchema.safeParse(req.query.status);
        if (!statusParsed.success) {
          res.status(400).json(errorBody('invalid_request', 'Invalid delivery status filter'));
          return;
        }
        statusFilter = statusParsed.data;
      }

      const endpointFilter =
        typeof req.query.endpointId === 'string' && req.query.endpointId !== ''
          ? req.query.endpointId
          : null;
      const cursor = decodeCursor(
        typeof req.query.cursor === 'string' ? req.query.cursor : undefined,
      );

      const conditions = ['d.application_id = $1'];
      const params: unknown[] = [app.id];
      if (statusFilter) {
        params.push(statusFilter);
        conditions.push(`d.status = $${params.length}`);
      }
      if (endpointFilter) {
        params.push(endpointFilter);
        conditions.push(`d.endpoint_id = $${params.length}`);
      }
      if (cursor) {
        params.push(cursor.createdAt, cursor.id);
        conditions.push(`(d.created_at, d.id) < ($${params.length - 1}, $${params.length})`);
      }
      params.push(PAGE_SIZE + 1);

      const rowsRes = await pool.query<{
        id: string;
        event_id: string;
        event_type: string;
        endpoint_id: string;
        endpoint_url: string;
        ordering_key: string | null;
        seq: string | null;
        status: string;
        attempt_count: number;
        next_attempt_at: Date;
        created_at: Date;
        completed_at: Date | null;
      }>(
        `select
           d.id, d.event_id, ev.type as event_type, d.endpoint_id, ep.url as endpoint_url,
           d.ordering_key, d.seq::text, d.status, d.attempt_count, d.next_attempt_at,
           d.created_at, d.completed_at
         from deliveries d
         join events ev on ev.id = d.event_id
         join endpoints ep on ep.id = d.endpoint_id
         where ${conditions.join(' and ')}
         order by d.created_at desc, d.id desc
         limit $${params.length}`,
        params,
      );

      const hasMore = rowsRes.rows.length > PAGE_SIZE;
      const slice = hasMore ? rowsRes.rows.slice(0, PAGE_SIZE) : rowsRes.rows;
      const last = slice[slice.length - 1];

      res.status(200).json({
        items: slice.map((r) => ({
          id: r.id,
          eventId: r.event_id,
          eventType: r.event_type,
          endpointId: r.endpoint_id,
          endpointUrl: r.endpoint_url,
          orderingKey: r.ordering_key,
          seq: r.seq,
          status: r.status,
          attemptCount: r.attempt_count,
          nextAttemptAt: r.next_attempt_at.toISOString(),
          createdAt: r.created_at.toISOString(),
          completedAt: r.completed_at ? r.completed_at.toISOString() : null,
        })),
        nextCursor: hasMore && last ? encodeCursor(last.created_at, last.id) : null,
      });
    })().catch(next);
  });

  router.get('/apps/:appId/deliveries/:id', (req: AuthenticatedRequest, res, next) => {
    void (async () => {
      const pool = deps.pool!;
      const app = await assertAppOwned(pool, req.params.appId!, req.user!.id);
      if (!app) {
        res.status(404).json(errorBody('not_found', 'Application not found'));
        return;
      }

      const delRes = await pool.query<{
        id: string;
        event_id: string;
        event_type: string;
        payload_text: string;
        event_created_at: Date;
        endpoint_id: string;
        endpoint_url: string;
        endpoint_status: string;
        endpoint_disabled_reason: string | null;
        ordering_key: string | null;
        seq: string | null;
        status: string;
        attempt_count: number;
        next_attempt_at: Date;
        expires_at: Date;
        created_at: Date;
        completed_at: Date | null;
      }>(
        `select
           d.id, d.event_id, ev.type as event_type, ev.payload_text, ev.created_at as event_created_at,
           d.endpoint_id, ep.url as endpoint_url, ep.status as endpoint_status,
           ep.disabled_reason as endpoint_disabled_reason,
           d.ordering_key, d.seq::text, d.status, d.attempt_count,
           d.next_attempt_at, d.expires_at, d.created_at, d.completed_at
         from deliveries d
         join events ev on ev.id = d.event_id
         join endpoints ep on ep.id = d.endpoint_id
         where d.id = $1 and d.application_id = $2
         limit 1`,
        [req.params.id, app.id],
      );

      const del = delRes.rows[0];
      if (!del) {
        res.status(404).json(errorBody('not_found', 'Delivery not found'));
        return;
      }

      const attemptsRes = await pool.query<{
        id: string;
        attempt_number: number;
        started_at: Date;
        finished_at: Date | null;
        result: string | null;
        status_code: number | null;
        error_code: string | null;
        response_excerpt: string | null;
        duration_ms: number | null;
      }>(
        `select id, attempt_number, started_at, finished_at, result, status_code, error_code, response_excerpt, duration_ms
         from delivery_attempts
         where delivery_id = $1
         order by attempt_number asc, started_at asc`,
        [del.id],
      );

      let blockingLaterCount = 0;
      if (del.ordering_key && del.seq && del.status === 'dead') {
        const blockRes = await pool.query<{ cnt: number }>(
          `select count(*)::int as cnt
           from deliveries
           where endpoint_id = $1
             and ordering_key = $2
             and seq > $3
             and status not in ('succeeded', 'skipped')`,
          [del.endpoint_id, del.ordering_key, del.seq],
        );
        blockingLaterCount = blockRes.rows[0]?.cnt ?? 0;
      }

      res.status(200).json({
        id: del.id,
        status: del.status,
        attemptCount: del.attempt_count,
        orderingKey: del.ordering_key,
        seq: del.seq,
        blockingLaterCount,
        nextAttemptAt: del.next_attempt_at.toISOString(),
        expiresAt: del.expires_at.toISOString(),
        createdAt: del.created_at.toISOString(),
        completedAt: del.completed_at ? del.completed_at.toISOString() : null,
        event: {
          id: del.event_id,
          type: del.event_type,
          payloadText: del.payload_text,
          createdAt: del.event_created_at.toISOString(),
        },
        endpoint: {
          id: del.endpoint_id,
          url: del.endpoint_url,
          status: del.endpoint_status,
          disabledReason: del.endpoint_disabled_reason,
        },
        attempts: attemptsRes.rows.map((a) => ({
          id: a.id,
          attemptNumber: a.attempt_number,
          startedAt: a.started_at.toISOString(),
          finishedAt: a.finished_at ? a.finished_at.toISOString() : null,
          result: a.result,
          statusCode: a.status_code,
          errorCode: a.error_code,
          responseExcerpt: a.response_excerpt,
          durationMs: a.duration_ms,
        })),
      });
    })().catch(next);
  });

  router.post('/apps/:appId/deliveries/:id/replay', (req: AuthenticatedRequest, res, next) => {
    void (async () => {
      const pool = deps.pool!;
      const app = await assertAppOwned(pool, req.params.appId!, req.user!.id);
      if (!app) {
        res.status(404).json(errorBody('not_found', 'Application not found'));
        return;
      }

      const client = await pool.connect();
      try {
        await client.query('begin');
        const delRes = await client.query<{
          id: string;
          status: string;
          ordering_key: string | null;
          endpoint_status: string;
        }>(
          `select d.id, d.status, d.ordering_key, ep.status as endpoint_status
           from deliveries d
           join endpoints ep on ep.id = d.endpoint_id
           where d.id = $1 and d.application_id = $2
           for update of d`,
          [req.params.id, app.id],
        );

        const del = delRes.rows[0];
        if (!del) {
          await client.query('rollback');
          res.status(404).json(errorBody('not_found', 'Delivery not found'));
          return;
        }
        if (del.endpoint_status === 'disabled') {
          await client.query('rollback');
          res
            .status(409)
            .json(
              errorBody(
                'endpoint_disabled',
                'Disabled because the receiver returned 410 Gone. Resume the endpoint before replaying.',
              ),
            );
          return;
        }
        if (del.ordering_key !== null && del.status === 'succeeded') {
          await client.query('rollback');
          res
            .status(409)
            .json(
              errorBody(
                'ordered_already_succeeded',
                'Ordered deliveries that already succeeded cannot be replayed',
              ),
            );
          return;
        }
        if (del.status !== 'dead') {
          await client.query('rollback');
          res.status(409).json(errorBody('invalid_state', 'Only dead deliveries can be replayed'));
          return;
        }

        await client.query(
          `update deliveries
           set status = 'pending',
               attempt_count = 0,
               next_attempt_at = now(),
               expires_at = now() + interval '7 days',
               completed_at = null,
               lease_expires_at = null
           where id = $1`,
          [del.id],
        );
        await client.query('commit');
        res.status(200).json({ id: del.id, status: 'pending' });
      } catch (error) {
        await client.query('rollback');
        throw error;
      } finally {
        client.release();
      }
    })().catch(next);
  });

  router.post('/apps/:appId/deliveries/:id/skip', (req: AuthenticatedRequest, res, next) => {
    void (async () => {
      const pool = deps.pool!;
      const app = await assertAppOwned(pool, req.params.appId!, req.user!.id);
      if (!app) {
        res.status(404).json(errorBody('not_found', 'Application not found'));
        return;
      }

      const client = await pool.connect();
      try {
        await client.query('begin');
        const delRes = await client.query<{
          id: string;
          status: string;
          ordering_key: string | null;
        }>(
          `select id, status, ordering_key
           from deliveries
           where id = $1 and application_id = $2
           for update`,
          [req.params.id, app.id],
        );
        const del = delRes.rows[0];
        if (!del) {
          await client.query('rollback');
          res.status(404).json(errorBody('not_found', 'Delivery not found'));
          return;
        }
        if (del.ordering_key === null || del.status !== 'dead') {
          await client.query('rollback');
          res
            .status(409)
            .json(errorBody('invalid_state', 'Only dead ordered deliveries can be skipped'));
          return;
        }

        await client.query(
          `update deliveries
           set status = 'skipped',
               completed_at = now(),
               lease_expires_at = null
           where id = $1`,
          [del.id],
        );
        await client.query('commit');
        res.status(200).json({ id: del.id, status: 'skipped' });
      } catch (error) {
        await client.query('rollback');
        throw error;
      } finally {
        client.release();
      }
    })().catch(next);
  });

  return router;
}
