# Architectural Decisions

Format: Choice, Reason, Alternative rejected.

## 001. Product name and `APP_NAME` config
- **Choice:** Name the product **Retryline**, stored in a single `APP_NAME` config variable and reused across UI copy and docs.
- **Reason:** Matches the repository name and keeps branding changeable in one place.
- **Alternative rejected:** Hardcoding "Webhook Relay" in multiple pages.

## 002. Full schema and least-privilege roles in Phase 0
- **Choice:** Create the full PostgreSQL schema and 5 roles (`retryline_migrator`, `retryline_ingestion`, `retryline_management`, `retryline_scheduler`, `retryline_worker`) in Phase 0 migrations, with passwords supplied solely via environment variables. Phases 1 to 3 use a dev/test-only seed script for user, application, endpoint, and API key.
- **Reason:** Enforces service isolation and schema integrity from day one without committing secrets or delaying Phase 1.
- **Alternative rejected:** Creating partial tables in Phase 0 and altering foreign keys later, or using a single superuser role for all services.

## 003. Replay attempt counters and expiry
- **Choice:** Replay resets `deliveries.attempt_count` to `0`, `expires_at` to `now() + 7 days`, and `next_attempt_at` to `now()`, while `delivery_attempts.attempt_number` keeps increasing monotonically. Replay is blocked on `disabled` endpoints until resumed.
- **Reason:** Gives a replayed delivery a full 8-attempt / 7-day retry window while preserving continuous historical numbering in the attempt timeline and preventing wasted attempts against `410` endpoints.
- **Alternative rejected:** Resetting `attempt_number` to 1 or granting only 1 attempt on replay.

## 004. Overview counts and endpoint last result
- **Choice:** Overview counts `accepted` (events created in 24 h), `succeeded` and `dead` (deliveries completed in 24 h), and `retrying` (current unfinished deliveries with `attempt_count > 0`, labelled "now"). Endpoint `lastResult` comes from its latest finished attempt.
- **Reason:** Avoids schema denormalization and clearly separates 24 h flow metrics from current retry backlog.
- **Alternative rejected:** Adding redundant summary columns to `endpoints` or mixing 24 h and instantaneous counts under one label.

## 005. Signing secret lifecycle and format
- **Choice:** Endpoint signing secrets use `whsec_<base64 of 32 bytes>`, with HMAC-SHA256 computed over the decoded 32 bytes. Plaintext secrets are returned once on create and rotate, never revealed later.
- **Reason:** Follows Standard Webhooks byte-key convention and limits secret exposure to creation/rotation time even though AES-256-GCM encryption is used internally for worker signing.
- **Alternative rejected:** Returning decrypted secrets on every `GET /endpoints/:id` request.

## 006. Circuit breaker and 410 / 429 / expiry semantics
- **Choice:** All delivery failures except `410` and `429` count toward the breaker. `429` consumes an attempt, honours `Retry-After` (capped at 24 h), and on a `half_open` probe reopens the breaker without doubling cooldown. Only a failed `half_open` probe doubles cooldown; an expired probe leaves the breaker `half_open`. `410` disables the endpoint and marks that delivery and its `pending` deliveries `dead`. Paused deliveries still expire after 7 days via the scheduler.
- **Reason:** Distinguishes rate-limit backpressure (`429`) and permanent removal (`410`) from endpoint outages while preventing concurrent failures from over-inflating cooldowns.
- **Alternative rejected:** Treating `429` as a circuit-breaker failure or leaving `pending` deliveries stuck forever on disabled endpoints.

## 007. Canonical idempotency hash and exact event type match
- **Choice:** `request_hash` is the SHA-256 hex digest of canonical JSON of `{ type, data, orderingKey }`. Endpoint `event_types` match by exact string equality (`{}` matches all).
- **Reason:** Avoids spurious `409` conflicts from JSON property ordering or whitespace differences, and keeps event filtering simple and deterministic.
- **Alternative rejected:** Hashing raw HTTP body bytes or introducing glob/wildcard matching not requested in the PRD.

## 008. API key prefix and soft revocation
- **Choice:** API keys use prefix `whk_`. `DELETE /api/apps/:appId/keys/:id` soft-revokes by setting `revoked_at`, and `GET /api/apps/:appId/keys` returns revoked keys marked as revoked.
- **Reason:** Preserves audit visibility of historical keys in the dashboard while immediately blocking authentication.
- **Alternative rejected:** Hard-deleting revoked keys or hiding them from the list.

## 009. Session cookie security and same-origin `/api` proxy
- **Choice:** `COOKIE_SECURE` defaults to `true`; `false` is allowed only in non-production environments, and production startup fails if `COOKIE_SECURE=false`. Vite (dev) and Caddy (prod) proxy `/api` on the same origin as the web app.
- **Reason:** Enables `SameSite=Lax` cookies without cross-origin CORS complexity while preventing accidental insecure cookie deployment.
- **Alternative rejected:** Disabling `Secure` silently or hosting the API on a separate origin requiring CORS credentials.

## 010. Monorepo tooling and service observability
- **Choice:** Use `pnpm` workspaces, TypeScript strict mode, ESLint flat config, Prettier, self-hosted `@fontsource/ibm-plex-sans` and `@fontsource/ibm-plex-mono`, and expose `/healthz`, `/readyz`, and private `/metrics` on all four backend services.
- **Reason:** Provides fast workspace installs with exact pinned versions, zero external font requests, and uniform health/metrics endpoints across all services.
- **Alternative rejected:** External font CDNs or inconsistent health endpoints across services.
