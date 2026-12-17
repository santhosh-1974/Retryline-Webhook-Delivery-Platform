# Retryline

A webhook delivery platform that accepts events over HTTP, fans them out to matching endpoints, signs payloads, retries failures with backoff, and records every delivery attempt.

> Note: All services currently share one PostgreSQL database (`apps/*` connect to one DB with least-privilege roles), and the deployment target is a single EC2 instance (single point of failure).

## Local setup

1. Copy `.env.example` to `.env` and fill in strong local passwords and a 32-byte hex `SIGNING_KEY_ENCRYPTION_KEY`:

   ```bash
   cp .env.example .env
   ```

2. Start PostgreSQL, Redis, and ElasticMQ:

   ```bash
   docker compose up -d
   ```

3. Install dependencies, run migrations, and sync per-service role passwords from `.env`:

   ```bash
   pnpm install
   pnpm migrate
   pnpm db:sync-roles
   ```

4. Verify typecheck, lint, formatting, build, and tests:

   ```bash
   pnpm typecheck
   pnpm lint
   pnpm format:check
   pnpm build
   pnpm test
   ```
