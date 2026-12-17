# 01. Product Requirements Document

Working name: **Retryline** (stored in one `APP_NAME` config value so it can be renamed).

## 1. What we are building
A service that accepts events from a developer's application and delivers them as signed HTTP requests (webhooks) to receiver URLs. It retries failures, records every attempt, and lets the developer resend failed deliveries.

## 2. For whom
| User | Need |
|---|---|
| Backend developer at a small team (primary) | Send webhooks without building retries and logs |
| Developer debugging a failed delivery | See what was sent, what came back, and resend it |
| Interviewer or reviewer (secondary) | Verify the reliability claims from the repo and docs |

## 3. Why
If a receiver is down and the sender does not retry, the event is lost. One slow receiver can also delay everyone else.

## 4. Goals
1. An event the API has accepted is not lost when any application process crashes.
2. Delivery is at least once. Duplicates are possible, and receivers detect them by message ID.
3. A failing or slow receiver does not stall deliveries to healthy receivers.
4. Events that share an ordering key arrive in acceptance order, per endpoint.
5. Every claim in the README is backed by a test or a measurement.

## 5. Non-goals
Exactly-once delivery, billing, teams and roles, password reset by email, email verification, SDKs, event transformation, dark mode, Kubernetes, Kafka, live multi-region deployment.

## 6. Features and acceptance criteria
| ID | Feature | Acceptance criteria |
|---|---|---|
| F1 | Sign up, log in, log out, delete account | Passwords hashed with argon2id. Deleting an account removes its data. |
| F2 | Applications | A user sees only their own applications. |
| F3 | API keys | Shown once. Stored only as a hash. A revoked key is rejected on the next request. |
| F4 | Endpoints | Create, edit, pause, resume, delete, rotate secret. Unsafe URLs are rejected. |
| F5 | Send event | Returns 202 only after the database commit. Fans out to every matching endpoint that is not disabled. |
| F6 | Idempotency | Same key and same body returns the original event. Same key, different body returns 409. Concurrent duplicates create one event. |
| F7 | Signed delivery | A receiver can verify the signature using the documented steps. |
| F8 | Retries | Follows the schedule in the TRD. After the last attempt or 7-day expiry the delivery is `dead`. A 410 response disables the endpoint and marks that delivery and its pending deliveries `dead`. |
| F9 | Replay and skip | A dead delivery can be resent (blocked if the endpoint is disabled until resumed). A dead ordered delivery can be skipped to unblock its key. |
| F10 | Delivery log | Every attempt shows time, status code, duration and truncated response. |
| F11 | Circuit breaker | Opens after 5 consecutive failures, probes with one request, ramps up after success. |
| F12 | Fair sharing | With one application flooding, other applications' deliveries still start. Target set in F-NFR below. |
| F13 | Ordering | With the same ordering key, event 2 is never sent to an endpoint before event 1 succeeds or is skipped. |
| F14 | Public pages | Landing, docs quickstart, privacy policy, terms and conditions, 404. |

## 7. Non-functional targets
These are targets to test, not results. Do not publish any number until it is measured.

- Ingestion p95 under 200 ms at 100 events per second on the deployment instance.
- First attempt starts within 2 s at p95 when the receiver is healthy and the queue is not overloaded.
- Fairness: while one application holds a backlog of 100,000 events, another application's p95 start delay stays under 5 s.
- Event payload limit: 256 KB. Retention: 30 days.

## 8. Scope by release
**Release 1 (basic, resume ready):** F1 to F10 and F14.
**Release 2 (hard features):** F11, F12, F13.
**Written design only:** two-region failover.
**Later:** separate databases per service, full chaos testing. Worker and scheduler crash tests are still required in Release 1.

## 9. Launch gate
Do not launch until all are true:
- [ ] Custom domain connected with HTTPS
- [ ] Favicon added
- [ ] Any "Made with AI" or builder badge removed (using a method the tool's terms allow)
- [ ] Privacy policy page live, with no placeholders
- [ ] Terms and conditions page live, with no placeholders
- [ ] Design rules in document 04 pass review

## 10. Privacy and terms content
These pages must describe what the system really does. Get them reviewed before inviting real users. This document is not legal advice.

- **Privacy:** data collected (email, password hash, IP address in server logs, event payloads, delivery responses), why, hosting provider and region, 30 day retention, log retention, session cookie, deletion, contact email.
- **Terms:** acceptable use (no spam, no attacks, no sensitive personal data in payloads), rate limits, no uptime guarantee, suspension, limitation of liability, governing law, contact.
