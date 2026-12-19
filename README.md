# Retryline

Retryline is a webhook delivery platform that accepts events over HTTP, fans them out to matching endpoints, signs payloads with HMAC-SHA256, retries failures with exponential backoff, isolates unhealthy targets with a circuit breaker, enforces per-application scheduling fairness, preserves strict per-key delivery order, and records every delivery attempt.

## Architecture

```
                         +--------------------+
                         |    apps/web (UI)   |
                         +---------+----------+
                                   | same-origin (/api proxy via Caddy/Vite)
                                   v
+---------------+      +-----------+-----------+      +---------------------+
| Producer Apps | ---> |   apps/ingestion-api  |      | apps/management-api |
+---------------+      |   POST /v1/events     |      | /api/auth, /api/apps|
                       +-----------+-----------+      +----------+----------+
                                   |                             |
                     +-------------+-----------------------------+
                     |             |                             |
                     v             v                             v
              +------+----+  +-----+-------+             +-------+-------+
              | PostgreSQL|  |    Redis    |             |  Amazon SQS / |
              | (5 roles) |  | Rate Limits |             | ElasticMQ     |
              +-----+-----+  +-------------+             +-------+-------+
                    ^                                            ^
                    |  claimDueDeliveries (fair RR + ordering)   |
              +-----+---------+                            +-----+------+
              | apps/scheduler| --- publish leaseToken --> | apps/worker|
              +---------------+                            +-----+------+
                                                                 | signed HTTPS POST
                                                                 v
                                                     +-----------+-----------+
                                                     | Customer Webhooks /   |
                                                     | apps/test-receiver    |
                                                     +-----------------------+
```

### Workspaces

- `apps/ingestion-api`: Public event ingestion API (`POST /v1/events`, `GET /v1/events/:id`), API key auth, canonical-JSON idempotency conflict checks (`409`), ordering sequence allocation, Redis ingestion rate limiting (`100/s` default), outbox event + delivery persistence.
- `apps/management-api`: Account signup/login (`Argon2id`, `HttpOnly`/`SameSite=Lax` sessions), same-origin checks, application/API-key/endpoint management, one-time signing secret display & 24 h zero-downtime secret rotation, cursor-paginated logs, replay, skip, pause/resume, and 24 h overview counts.
- `apps/scheduler`: Polls PostgreSQL for due deliveries using circular round-robin across applications (`FOR NO KEY UPDATE` in canonical app ID order + `FOR UPDATE OF d SKIP LOCKED` per delivery), enforces 50 in-flight/app and `current_limit` per endpoint, enforces half-open breaker probes and strict per-`(endpoint, orderingKey)` head-of-line order, publishes `{ deliveryId, leaseToken }` to SQS, recovers expired leases, expires 7-day pending deliveries, and runs 30-day retention cleanup.
- `apps/worker`: Consumes SQS delivery leases, re-validates endpoint DNS against private/link-local/loopback IP ranges right before connecting (pinned IP + TLS SNI + redirects disabled), signs `t.<payload>` with HMAC-SHA256 (`Webhook-Signature`, dual signatures during 24 h rotation), handles 8-attempt backoff with jitter, `410 Gone` auto-disable, `429 Retry-After`, and closed/open/half-open circuit breaker transitions with `1 -> 2 -> 4 -> 5` recovery ramp.
- `apps/web`: React + TypeScript + Vite console with self-hosted IBM Plex Sans/Mono, design tokens from `docs/04_UI_UX_BRIEF.md`, public Docs/Privacy/Terms pages, Overview, Applications, Endpoints, Events, Deliveries (with Attempt Timeline, Replay, and Skip), API Keys, and Settings.
- `apps/test-receiver`: Local and test webhook sink (`POST /webhook`, `GET /_requests`, `POST /_control`, `POST /_reset`).
- `packages/{config,shared,db}`: Typed Zod env config, crypto/signing/SSRF/rate-limit/SQS/retry helpers, database pools, migrations, least-privilege role password sync, and dev/test seeding.

## Key Architectural Trade-Offs

1. **Shared PostgreSQL database:** All four backend services share one PostgreSQL database (`migrations/0001_roles.sql`..`0003_role_grants.sql`) with separate least-privilege roles (`retryline_ingestion`, `retryline_management`, `retryline_scheduler`, `retryline_worker`, and `retryline_migrator`). This keeps event+delivery ingestion transactional without cross-service Saga complexity, at the cost of coupling database scaling and schema deployments across services.
2. **Single EC2 deployment (SPOF):** Production deployment (`deploy/docker-compose.prod.yml` + `deploy/Caddyfile` + `docs/deploy.md`) targets a single EC2 instance in `ap-south-1`, which is a single point of failure for compute, Redis, and local PostgreSQL. See [docs/two-region.md](docs/two-region.md) for the multi-region active-standby failover design, async replication lag trade-offs, and duplicate delivery implications.
3. **Database-backed scheduling + SQS handoff:** `scheduler` owns fairness, ordering, and circuit-breaker admission in SQL (`FOR NO KEY UPDATE` + `SKIP LOCKED`) while SQS acts strictly as a wake-up/work queue carrying `{ deliveryId, leaseToken }`. `worker` verifies `lease_token` atomically in SQL so duplicate or stale SQS messages are safely ignored.

## Local Setup

1. Copy `.env.example` to `.env` and populate passwords plus a 32-byte hex `SIGNING_KEY_ENCRYPTION_KEY`:

   ```bash
   cp .env.example .env
   ```

2. Start PostgreSQL 16, Redis 7, and ElasticMQ:

   ```bash
   docker compose up -d
   ```

3. Install dependencies, run SQL migrations, and sync per-role database passwords from `.env`:

   ```bash
   pnpm install --frozen-lockfile
   pnpm migrate
   pnpm db:sync-roles
   ```

4. Optionally seed a local developer user, application, API key, and endpoint pointing at `test-receiver`:

   ```bash
   pnpm --filter @retryline/db exec tsx src/seed.ts
   ```

5. Build, typecheck, lint, format-check, and run the test suite:

   ```bash
   pnpm build
   pnpm typecheck
   pnpm lint
   pnpm format:check
   pnpm test
   ```

## Load Testing (`k6`)

Two `k6` scripts in `load/` verify the PRD targets against a running stack:

- `load/ingestion.js`: Sustains `100` events/s (`POST /v1/events`) with `p(95) < 200ms` and `< 1%` error thresholds.
- `load/fairness.js`: Sends a `2000`-event burst on one application while probing delivery delay on a second healthy application (`p(95) < 5000ms` start-to-succeed latency threshold).

Example invocation against a running local or staging deployment:

```bash
k6 run -e BASE_URL=http://localhost:3001 -e API_KEY=whk_your_key load/ingestion.js
k6 run -e BASE_URL=http://localhost:3001 -e FLOOD_API_KEY=whk_flood -e HEALTHY_API_KEY=whk_healthy load/fairness.js
```

Note: Live `k6` throughput and latency numbers are intentionally not published until measured against the running Docker/EC2 target environment.

## Production Deployment & Backup

Deployment configuration lives under `deploy/` and is documented in [docs/deploy.md](docs/deploy.md):

- `deploy/docker-compose.prod.yml` and `deploy/Caddyfile` (same-origin `/api/*` and `/v1/*` reverse proxy + SPA static serving with TLS).
- `deploy/backup.sh` and `deploy/restore-test.sh` (automated custom-format `pg_dump` and scratch `pg_restore` verification exercised in CI on every push).
- All 4 backend services expose `/healthz` (process), `/readyz` (PostgreSQL check), and private `/metrics` (`Prometheus` text format, kept off public Caddy routes).

## Launch Gate Checklist

Before opening public traffic, complete these operator steps:

1. Provision an AWS account in `ap-south-1` with a billing/budget alert and an EC2 instance (`docker` + `docker compose`).
2. Point your custom domain DNS to the EC2 public IP so Caddy can issue HTTPS certificates automatically.
3. Review the Privacy Policy and Terms & Conditions copy in `apps/web/src/pages/PublicPages.tsx` with your real operator name and contact email.
