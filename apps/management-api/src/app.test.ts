import crypto from 'node:crypto';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createPool, pingDb } from '@retryline/db';
import {
  RedisRateLimiter,
  createId,
  createRedisClient,
  parseEncryptionKey,
} from '@retryline/shared';
import { createManagementApp } from './app.js';

describe('management-api', () => {
  it('exposes /healthz, /readyz, private /metrics, and blocks cross-origin POST requests', async () => {
    const app = createManagementApp({ checkReady: async () => true, cookieSecure: false });

    const healthz = await request(app).get('/healthz');
    expect(healthz.status).toBe(200);
    expect(healthz.body).toEqual({ status: 'ok', service: 'management-api' });

    const metrics = await request(app).get('/metrics');
    expect(metrics.status).toBe(200);
    expect(metrics.text).toContain('retryline_management_up 1');

    const crossOrigin = await request(app)
      .post('/api/auth/login')
      .set('origin', 'https://evil.example.com')
      .send({ email: 'a@example.com', password: 'password123456' });
    expect(crossOrigin.status).toBe(403);
    expect(crossOrigin.body.error.code).toBe('invalid_origin');
  });

  if (process.env.DATABASE_URL_MIGRATOR) {
    it('supports full account, app, key, endpoint, cross-user 404, overview, replay, and skip flows', async () => {
      const migratorPool = createPool(process.env.DATABASE_URL_MIGRATOR!, 4);
      const managementPool = createPool(
        process.env.DATABASE_URL_MANAGEMENT ?? process.env.DATABASE_URL_MIGRATOR!,
        4,
      );
      const encryptionKey = parseEncryptionKey(crypto.randomBytes(32).toString('hex'));
      const redis = process.env.REDIS_URL ? createRedisClient(process.env.REDIS_URL) : null;

      const emailA = `owner-a-${Date.now()}@example.com`;
      const emailB = `owner-b-${Date.now()}@example.com`;
      const password = 'CorrectHorseBatteryStaple1';

      try {
        const app = createManagementApp({
          pool: managementPool,
          cookieSecure: false,
          encryptionKey,
          allowInsecureTargets: false,
          loginRateLimiter: redis
            ? {
                checkLoginLimit: (ip, email) =>
                  new RedisRateLimiter(redis).checkLoginLimit(ip, email, 5),
              }
            : undefined,
          checkReady: () => pingDb(managementPool),
        });

        const agentA = request.agent(app);
        const agentB = request.agent(app);

        // 1. Signup & duplicate signup error
        const signupA = await agentA.post('/api/auth/signup').send({ email: emailA, password });
        expect(signupA.status).toBe(201);
        expect(signupA.body.user.email).toBe(emailA);

        const dupSignup = await request(app)
          .post('/api/auth/signup')
          .send({ email: emailA, password });
        expect(dupSignup.status).toBe(409);
        expect(dupSignup.body.error.message).toBe(
          'An account with this email already exists. Log in instead.',
        );

        // Verify password stored as argon2id
        const pwRow = await migratorPool.query<{ password_hash: string }>(
          'select password_hash from users where email = $1',
          [emailA],
        );
        expect(pwRow.rows[0]?.password_hash.startsWith('$argon2id$')).toBe(true);

        // 2. Wrong password + login rate limit
        const badLogin = await request(app)
          .post('/api/auth/login')
          .send({ email: emailA, password: 'wrong-password-1234' });
        expect(badLogin.status).toBe(401);
        expect(badLogin.body.error.message).toBe('Email or password is incorrect.');

        if (redis) {
          const rlEmail = `rl-user-${Date.now()}@example.com`;
          // 1 earlier badLogin + 3 here = 4 attempts from loopback IP so far
          for (let i = 0; i < 3; i++) {
            const fail = await request(app)
              .post('/api/auth/login')
              .send({ email: rlEmail, password: 'wrong-password-1234' });
            expect(fail.status).toBe(401);
          }
          // 5th attempt from this IP is still allowed (401); 6th attempt is rate-limited (429)
          const fifth = await request(app)
            .post('/api/auth/login')
            .send({ email: rlEmail, password: 'wrong-password-1234' });
          expect(fifth.status).toBe(401);

          const sixth = await request(app)
            .post('/api/auth/login')
            .send({ email: rlEmail, password: 'wrong-password-1234' });
          expect(sixth.status).toBe(429);
          expect(sixth.body.error.message).toBe('Too many attempts. Try again in 1 minute.');
        }

        // 3. Create & rename application
        const createApp = await agentA.post('/api/apps').send({ name: 'Billing' });
        expect(createApp.status).toBe(201);
        const appId = createApp.body.id as string;

        const renameApp = await agentA.patch(`/api/apps/${appId}`).send({ name: 'Billing Prod' });
        expect(renameApp.status).toBe(200);
        expect(renameApp.body.name).toBe('Billing Prod');

        // 4. Cross-user access returns 404
        await agentB.post('/api/auth/signup').send({ email: emailB, password });
        const crossGet = await agentB.get(`/api/apps/${appId}`);
        expect(crossGet.status).toBe(404);
        const crossPatch = await agentB.patch(`/api/apps/${appId}`).send({ name: 'Stolen' });
        expect(crossPatch.status).toBe(404);

        // 5. API key create (once) + soft revoke (listed as revoked)
        const keyRes = await agentA.post(`/api/apps/${appId}/keys`).send({ name: 'Primary key' });
        expect(keyRes.status).toBe(201);
        expect(keyRes.body.rawKey).toMatch(/^whk_/);
        const keyId = keyRes.body.id as string;

        const revokeRes = await agentA.delete(`/api/apps/${appId}/keys/${keyId}`);
        expect(revokeRes.status).toBe(200);

        const keysList = await agentA.get(`/api/apps/${appId}/keys`);
        expect(keysList.status).toBe(200);
        expect(keysList.body.items).toHaveLength(1);
        expect(keysList.body.items[0].revokedAt).not.toBeNull();
        expect(keysList.body.items[0].rawKey).toBeUndefined();

        // 6. Endpoints: unsafe URL rejected, valid HTTPS accepted, secret shown once, rotate, pause/resume
        const unsafeEp = await agentA
          .post(`/api/apps/${appId}/endpoints`)
          .send({ url: 'http://127.0.0.1:8080/hook', eventTypes: [] });
        expect(unsafeEp.status).toBe(400);
        expect(unsafeEp.body.error.message).toBe(
          'Use a public HTTPS address. Private and local addresses are blocked.',
        );

        const createEp = await agentA
          .post(`/api/apps/${appId}/endpoints`)
          .send({ url: 'https://hooks.example.com/events', eventTypes: ['order.paid'] });
        expect(createEp.status).toBe(201);
        expect(createEp.body.secret).toMatch(/^whsec_/);
        const epId = createEp.body.id as string;

        const getEp = await agentA.get(`/api/apps/${appId}/endpoints/${epId}`);
        expect(getEp.status).toBe(200);
        expect(getEp.body.secret).toBeUndefined();

        const rotEp = await agentA.post(`/api/apps/${appId}/endpoints/${epId}/rotate-secret`);
        expect(rotEp.status).toBe(200);
        expect(rotEp.body.secret).toMatch(/^whsec_/);
        expect(rotEp.body.secret).not.toBe(createEp.body.secret);
        expect(rotEp.body.previousSecretExpiresAt).toBeTruthy();

        const pauseEp = await agentA.post(`/api/apps/${appId}/endpoints/${epId}/pause`);
        expect(pauseEp.status).toBe(200);
        expect(pauseEp.body.status).toBe('paused');

        // 7. Seed events/deliveries/attempts for overview, detail, replay-on-disabled block, resume+replay, and skip
        const evt1 = createId('evt');
        const evt2 = createId('evt');
        const del1 = createId('del');
        const del2 = createId('del');
        const att1 = createId('att');

        await migratorPool.query(
          `insert into events (id, application_id, type, payload_text, request_hash, idempotency_key, ordering_key)
           values ($1, $3, 'order.paid', '{"id":"1"}', 'h1', 'ik1', 'ord-1'),
                  ($2, $3, 'order.paid', '{"id":"2"}', 'h2', 'ik2', 'ord-1')`,
          [evt1, evt2, appId],
        );
        await migratorPool.query(
          `update endpoints set status = 'disabled', disabled_reason = '410 Gone' where id = $1`,
          [epId],
        );
        await migratorPool.query(
          `insert into deliveries (id, application_id, event_id, endpoint_id, ordering_key, seq, status, attempt_count, completed_at)
           values ($1, $3, $4, $5, 'ord-1', 1, 'dead', 8, now()),
                  ($2, $3, $6, $5, 'ord-1', 2, 'pending', 0, null)`,
          [del1, del2, appId, evt1, epId, evt2],
        );
        await migratorPool.query(
          `insert into delivery_attempts (id, delivery_id, lease_token, attempt_number, finished_at, result, status_code, duration_ms, response_excerpt)
           values ($1, $2, 1, 1, now(), 'failure', 410, 42, 'Gone')`,
          [att1, del1],
        );

        const overviewRes = await agentA.get(`/api/apps/${appId}/overview`);
        expect(overviewRes.status).toBe(200);
        expect(overviewRes.body).toMatchObject({
          accepted: 2,
          succeeded: 0,
          dead: 1,
          retrying: 0,
          hasEvents: true,
        });

        const delDetail = await agentA.get(`/api/apps/${appId}/deliveries/${del1}`);
        expect(delDetail.status).toBe(200);
        expect(delDetail.body.blockingLaterCount).toBe(1);
        expect(delDetail.body.attempts).toHaveLength(1);

        // Replay blocked while endpoint is 410-disabled
        const blockedReplay = await agentA.post(`/api/apps/${appId}/deliveries/${del1}/replay`);
        expect(blockedReplay.status).toBe(409);

        // Resume endpoint -> replay succeeds and resets attempt_count to 0
        await agentA.post(`/api/apps/${appId}/endpoints/${epId}/resume`);
        const okReplay = await agentA.post(`/api/apps/${appId}/deliveries/${del1}/replay`);
        expect(okReplay.status).toBe(200);
        expect(okReplay.body.status).toBe('pending');

        const afterReplay = await migratorPool.query<{ attempt_count: number; status: string }>(
          'select attempt_count, status from deliveries where id = $1',
          [del1],
        );
        expect(afterReplay.rows[0]).toEqual({ attempt_count: 0, status: 'pending' });

        // Mark dead again and test Skip
        await migratorPool.query(`update deliveries set status = 'dead' where id = $1`, [del1]);
        const skipRes = await agentA.post(`/api/apps/${appId}/deliveries/${del1}/skip`);
        expect(skipRes.status).toBe(200);
        expect(skipRes.body.status).toBe('skipped');

        // 8. Logout & delete account
        const logoutRes = await agentA.post('/api/auth/logout');
        expect(logoutRes.status).toBe(200);
        const meAfterLogout = await agentA.get('/api/me');
        expect(meAfterLogout.status).toBe(401);

        const delB = await agentB.delete('/api/me');
        expect(delB.status).toBe(200);
        const bGone = await migratorPool.query('select id from users where email = $1', [emailB]);
        expect(bGone.rows).toHaveLength(0);
      } finally {
        await migratorPool.query('delete from users where email in ($1, $2)', [emailA, emailB]);
        if (redis) await redis.quit();
        await Promise.all([migratorPool.end(), managementPool.end()]);
      }
    }, 30_000);
  }
});
