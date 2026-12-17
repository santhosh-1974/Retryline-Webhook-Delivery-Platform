# 02. Technical Requirements Document

## 1. Stack
| Area | Choice |
|---|---|
| Language | TypeScript (strict), Node.js 22 LTS, pnpm workspaces, ESLint flat config, Prettier |
| HTTP | Express, Zod for validation |
| Database | PostgreSQL, plain SQL migrations, `pg` driver (no ORM for claim queries), 4 service roles plus 1 migrator role (no passwords in repo) |
| Queue | AWS SQS; ElasticMQ locally |
| Rate limiting | Redis |
| Web | React, Vite, plain CSS with variables, self-hosted `@fontsource/ibm-plex-sans` and `@fontsource/ibm-plex-mono` |
| Tests | Vitest, Supertest, Testcontainers |
| Load test | k6 |
| Delivery | Docker Compose, GitHub Actions, one AWS EC2 instance, Caddy for HTTPS |

Pin exact dependency versions and commit the lockfile.

## 2. Architecture
```
Sender -> ingestion-api -> PostgreSQL <- management-api <- Web dashboard
                               |
                           scheduler (x2) -> SQS -> worker (xN) -> Receiver
```
| Service | Owns |
|---|---|
| ingestion-api | API key auth, rate limit, idempotency, storing events and deliveries |
| scheduler | Claiming due deliveries, fairness, ordering, lease recovery, retention job |
| worker | Signing, safe HTTP calls, recording results, breaker updates |
| management-api | Sessions, dashboard data, endpoints, keys, replay, skip |

**Stated trade-off:** all services share one database. This is not database-per-service microservices. One EC2 instance is also a single point of failure. Say both in the README.

## 3. Repository
```
apps/{ingestion-api,management-api,scheduler,worker,web,test-receiver}
packages/{db,shared,config}
migrations/  load/  docs/  docker-compose.yml  .env.example
```

## 4. Public API (ingestion)
Auth: `Authorization: Bearer <api_key>` (API keys start with `whk_`). All prefixed IDs use `usr_`, `app_`, `key_`, `ep_`, `evt_`, `del_`, `att_`.

`POST /v1/events`, header `Idempotency-Key` (required, 1 to 255 characters). `request_hash` is SHA-256 of canonical JSON of `{ type, data, orderingKey }`. Endpoint `event_types` match exact strings (empty list matches all).
```json
{ "type": "order.paid", "data": { "orderId": "101" }, "orderingKey": "order-101" }
```
`orderingKey` is optional. Response `202`:
```json
{ "id": "evt_...", "deliveries": 2 }
```
Errors: `400` invalid, `401` bad key, `409` idempotency conflict, `413` too large, `429` rate limited (with `Retry-After`), `503` database unavailable.

`GET /v1/events/:id` returns the event and delivery statuses.

Error shape everywhere: `{ "error": { "code": "string", "message": "string" } }`.

## 5. Management API
Session cookie auth. Prefix `/api`.

| Method and path | Purpose |
|---|---|
| POST /auth/signup, /auth/login, /auth/logout; GET /me; DELETE /me | Account |
| GET, POST /apps; PATCH, DELETE /apps/:appId | Applications (only applications can be renamed) |
| GET /apps/:appId/overview | Real counts: `accepted` = events in 24 h; `succeeded` and `dead` = deliveries completed in 24 h; `retrying` = current unfinished deliveries with `attempt_count > 0` ("now") |
| GET, POST /apps/:appId/keys; DELETE /apps/:appId/keys/:id | API keys (`DELETE` soft-revokes; `GET` includes revoked keys marked as revoked) |
| GET, POST /apps/:appId/endpoints; GET, PATCH, DELETE .../:id | Endpoints (list includes `lastResult` from latest finished attempt; secret returned once on create and rotate, no reveal later) |
| POST .../endpoints/:id/{pause,resume,rotate-secret} | Endpoint actions |
| GET /apps/:appId/events; GET .../:eventId | Events |
| GET /apps/:appId/deliveries?status=; GET .../:id | Deliveries and attempts |
| POST .../deliveries/:id/{replay,skip} | Recovery actions (replay resets `attempt_count` to 0, `expires_at` to `now + 7 days`, `next_attempt_at` to `now`, while `attempt_number` keeps increasing; replay blocked while endpoint is `disabled`) |

Lists use cursor pagination, 50 per page.

## 6. Outbound request
Body is the exact stored string: `{"id":"evt_...","type":"order.paid","createdAt":"...","data":{...}}`

| Header | Value |
|---|---|
| webhook-id | Event ID, same on every retry |
| webhook-timestamp | Unix seconds of this attempt |
| webhook-signature | `v1,` + base64 HMAC-SHA256 of `id.timestamp.body` using the decoded 32 bytes of `whsec_<base64>` |

During secret rotation send two space-separated signatures for 24 hours. Receivers compare in constant time and reject timestamps older than 5 minutes.

## 7. Delivery rules
**Accept (one transaction):** insert event, insert one delivery per matching endpoint that is not disabled (paused ones wait), assign ordering sequence. The delivery rows are the outbox. Lock ordering stream rows in endpoint ID order to avoid deadlocks.

**Claim (scheduler, every 500 ms):**
1. Pick applications with due work, round robin.
2. Lock the application row with `FOR NO KEY UPDATE SKIP LOCKED` (ingestion is not blocked).
3. Respect in-flight limits: 50 per application, and per endpoint its `current_limit` (maximum 5).
4. Select eligible deliveries (see below) with `FOR UPDATE SKIP LOCKED`.
5. Set `queued`, increment `lease_token`, set lease to 5 minutes. Commit.
6. Send `{deliveryId, leaseToken}` to SQS. If sending fails, the lease expires and it is claimed again.

**Eligible:** `pending`, `next_attempt_at <= now()`, endpoint active, breaker allows it, and for ordered deliveries no lower sequence on the same endpoint and key that is not `succeeded` or `skipped`.

**Worker:**
1. `UPDATE ... SET status='delivering' WHERE id=? AND lease_token=? AND status='queued'`, set a 60 s lease, insert the attempt row. If no row changes, delete the message and stop.
2. Send with a 10 s total timeout. Store at most 4 KB of the response.
3. In one transaction, update the delivery only if `lease_token` still matches and status is `delivering`, finish the attempt and update the breaker.
4. Delete the SQS message after commit.

**Recovery:** `queued` or `delivering` rows with an expired lease return to `pending`; an unfinished attempt is marked `unknown`. SQS visibility timeout is 60 s, with a dead-letter queue after 5 receives.

The lease token stops an old worker from overwriting newer results. It cannot stop an already sent request from arriving, so delivery is at least once.

**Responses:** 2xx is success. 3xx is a failure and is not followed. 410 disables the endpoint and marks that delivery and its `pending` deliveries `dead` (replay is blocked until resumed). 429 honours `Retry-After`, capped at 24 h. Everything else, including timeouts, is a failure.

**Retry schedule:** 8 attempts. Delays after each failure: 1 m, 5 m, 30 m, 2 h, 5 h, 10 h, 24 h, each with 20% random jitter. A delivery that has not finished 7 days after creation or last replay becomes `dead` (including paused deliveries; the scheduler handles expiry). Replay resets `attempt_count` to `0`, `expires_at` to `now() + 7 days`, and `next_attempt_at` to `now()`, while `delivery_attempts.attempt_number` keeps increasing.

**Circuit breaker:** All failures except 410 and 429 count toward the breaker; 5 consecutive failures opens it for 30 s. Half-open allows one probe. A failed probe doubles the wait, up to 10 minutes (only a failed probe doubles cooldown). A 429 still uses an attempt; on a probe it reopens the breaker without doubling. An expired probe leaves the breaker `half_open`. A successful probe closes it with `current_limit = 1`, doubling on each success up to 5. Waiting while open uses no attempts.

**Ordering:** a dead delivery blocks only its own key on that endpoint until replayed or skipped. Ordered deliveries that already succeeded cannot be replayed.

## 8. Security
- HTTPS targets on port 443 only, no credentials in URLs.
- Resolve DNS at send time, reject private, loopback, link-local and reserved addresses (IPv4 and IPv6, including 169.254.169.254), and connect to the checked IP while keeping the hostname for TLS.
- `ALLOW_INSECURE_TARGETS` exists for local tests only. The app must refuse to start if it is set in production.
- Secrets for signing are encrypted with AES-256-GCM; the key comes from the environment, never from the repo.
- Session cookies: HttpOnly, SameSite=Lax, and `COOKIE_SECURE` defaulting to `true` (`false` allowed only locally; production must refuse to start if `COOKIE_SECURE=false`). Proxy `/api` on the same origin and check `Origin` on state-changing requests.
- Rate limits: 100 events per second per application, 5 login attempts per minute per IP and per email.
- Never log API keys, secrets, passwords or payloads.

## 9. Observability and operations
Structured JSON logs with `eventId` and `deliveryId`. `/healthz`, `/readyz`, and private `/metrics` on all four backend services (`ingestion-api`, `management-api`, `scheduler`, `worker`). Metrics: ingestion rate, start delay, attempt results, queue depth, pending and dead counts. One dashboard. Nightly `pg_dump` to S3 and one tested restore. Set an AWS budget alert.

"Not lost" covers process crashes. A lost database disk can lose events since the last backup.

## 10. Required tests
Concurrent duplicate keys; scheduler killed after commit and before SQS send; worker killed after sending and before recording; stale lease result rejected; two schedulers never claim one row twice; ordering with a failing first event; fairness with one flooding application; SSRF cases including DNS to a private IP; signature verification; cross-user access returns 404.

## 11. Two-region design (document only)
Write `docs/two-region.md`: primary and standby, database replication lag, failover decision, duplicate deliveries after failover, cost.
