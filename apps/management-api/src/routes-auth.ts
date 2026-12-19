import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import type { Pool } from '@retryline/db';
import { createId, errorBody, type LoginRateLimiter } from '@retryline/shared';
import {
  SESSION_COOKIE_NAME,
  SESSION_TTL_MS,
  clearSessionCookie,
  createSessionToken,
  hashPassword,
  hashSessionToken,
  parseCookies,
  setSessionCookie,
  verifyPassword,
} from './security.js';

export interface AuthenticatedUser {
  id: string;
  email: string;
  createdAt: string;
}

export type AuthenticatedRequest = Request & { user?: AuthenticatedUser };

const emailSchema = z
  .string()
  .trim()
  .email()
  .max(254)
  .transform((v) => v.toLowerCase());
const passwordSchema = z.string().min(12).max(128);

const authBodySchema = z.object({
  email: emailSchema,
  password: passwordSchema,
});

export function createRequireAuth(pool: Pool | null) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    void (async () => {
      if (!pool) {
        res.status(503).json(errorBody('service_unavailable', 'Database unavailable'));
        return;
      }
      const cookies = parseCookies(req.header('cookie'));
      const rawToken = cookies[SESSION_COOKIE_NAME];
      if (!rawToken) {
        res.status(401).json(errorBody('unauthorized', 'Authentication required'));
        return;
      }
      const tokenHash = hashSessionToken(rawToken);
      const result = await pool.query<{ id: string; email: string; created_at: Date }>(
        `select u.id, u.email, u.created_at
         from sessions s
         join users u on u.id = s.user_id
         where s.token_hash = $1
           and s.expires_at > now()
         limit 1`,
        [tokenHash],
      );
      const row = result.rows[0];
      if (!row) {
        res.status(401).json(errorBody('unauthorized', 'Session expired or invalid'));
        return;
      }
      req.user = {
        id: row.id,
        email: row.email,
        createdAt: row.created_at.toISOString(),
      };
      next();
    })().catch(next);
  };
}

export interface AuthRouterDeps {
  pool: Pool | null;
  cookieSecure: boolean;
  loginRateLimiter?: LoginRateLimiter;
}

export function createAuthRouter(deps: AuthRouterDeps): Router {
  const router = Router();
  const requireAuth = createRequireAuth(deps.pool);

  router.post('/auth/signup', (req, res, next) => {
    void (async () => {
      if (!deps.pool) {
        res.status(503).json(errorBody('service_unavailable', 'Database unavailable'));
        return;
      }
      const parsed = authBodySchema.safeParse(req.body);
      if (!parsed.success) {
        res
          .status(400)
          .json(
            errorBody(
              'invalid_request',
              parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
            ),
          );
        return;
      }

      const { email, password } = parsed.data;
      const passwordHash = await hashPassword(password);
      const userId = createId('usr');
      const session = createSessionToken();
      const expiresAt = new Date(Date.now() + SESSION_TTL_MS);

      const client = await deps.pool.connect();
      try {
        await client.query('begin');
        const userRes = await client.query<{ id: string; email: string; created_at: Date }>(
          `insert into users (id, email, password_hash)
           values ($1, $2, $3)
           on conflict (email) do nothing
           returning id, email, created_at`,
          [userId, email, passwordHash],
        );
        const user = userRes.rows[0];
        if (!user) {
          await client.query('rollback');
          res
            .status(409)
            .json(
              errorBody(
                'email_exists',
                'An account with this email already exists. Log in instead.',
              ),
            );
          return;
        }

        await client.query(
          `insert into sessions (token_hash, user_id, expires_at)
           values ($1, $2, $3)`,
          [session.tokenHash, user.id, expiresAt],
        );
        await client.query('commit');

        setSessionCookie(res, session.rawToken, deps.cookieSecure);
        res.status(201).json({
          user: {
            id: user.id,
            email: user.email,
            createdAt: user.created_at.toISOString(),
          },
        });
      } catch (error) {
        await client.query('rollback');
        throw error;
      } finally {
        client.release();
      }
    })().catch(next);
  });

  router.post('/auth/login', (req, res, next) => {
    void (async () => {
      if (!deps.pool) {
        res.status(503).json(errorBody('service_unavailable', 'Database unavailable'));
        return;
      }

      const parsed = z
        .object({
          email: emailSchema,
          password: z.string().min(1).max(128),
        })
        .safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json(errorBody('invalid_request', 'Valid email and password are required'));
        return;
      }

      const { email, password } = parsed.data;
      if (deps.loginRateLimiter) {
        const ip = req.ip || req.socket.remoteAddress || 'unknown';
        const decision = await deps.loginRateLimiter.checkLoginLimit(ip, email);
        if (!decision.allowed) {
          res.setHeader('Retry-After', String(decision.retryAfterSeconds));
          res
            .status(429)
            .json(errorBody('rate_limited', 'Too many attempts. Try again in 1 minute.'));
          return;
        }
      }

      const userRes = await deps.pool.query<{
        id: string;
        email: string;
        password_hash: string;
        created_at: Date;
      }>(`select id, email, password_hash, created_at from users where email = $1 limit 1`, [
        email,
      ]);

      const user = userRes.rows[0];
      if (!user || !(await verifyPassword(user.password_hash, password))) {
        res.status(401).json(errorBody('invalid_credentials', 'Email or password is incorrect.'));
        return;
      }

      const session = createSessionToken();
      const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
      await deps.pool.query(
        `insert into sessions (token_hash, user_id, expires_at) values ($1, $2, $3)`,
        [session.tokenHash, user.id, expiresAt],
      );

      setSessionCookie(res, session.rawToken, deps.cookieSecure);
      res.status(200).json({
        user: {
          id: user.id,
          email: user.email,
          createdAt: user.created_at.toISOString(),
        },
      });
    })().catch(next);
  });

  router.post('/auth/logout', (req, res, next) => {
    void (async () => {
      if (deps.pool) {
        const cookies = parseCookies(req.header('cookie'));
        const rawToken = cookies[SESSION_COOKIE_NAME];
        if (rawToken) {
          await deps.pool.query(`delete from sessions where token_hash = $1`, [
            hashSessionToken(rawToken),
          ]);
        }
      }
      clearSessionCookie(res, deps.cookieSecure);
      res.status(200).json({ ok: true });
    })().catch(next);
  });

  router.get('/me', requireAuth, (req: AuthenticatedRequest, res) => {
    res.status(200).json({ user: req.user });
  });

  router.delete('/me', requireAuth, (req: AuthenticatedRequest, res, next) => {
    void (async () => {
      if (!deps.pool || !req.user) return;
      await deps.pool.query(`delete from users where id = $1`, [req.user.id]);
      clearSessionCookie(res, deps.cookieSecure);
      res.status(200).json({ ok: true });
    })().catch(next);
  });

  return router;
}
