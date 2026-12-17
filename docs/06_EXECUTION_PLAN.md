# 06. Execution Plan

Estimate: 14 weeks at 15 to 20 hours a week. Do not start a phase until the previous exit check passes.

| Phase | Weeks | Work | Exit check |
|---|---|---|---|
| 0. Setup | 1 (first days) | Repo, TypeScript, Compose, PostgreSQL, full schema and roles migrations, CI | CI passes on a clean clone |
| 1. One path | 1 | POST /v1/events (checks dev/test-seeded API key, requires Idempotency-Key), temporary DB-reading worker, test receiver | One event delivered, end to end test passes |
| 2. Reliability | 2-3 | Idempotency duplicates, scheduler, leases, SQS, retries, dead state | Crash and duplicate tests pass |
| 3. Security | 4 | API keys, signing, SSRF defence, rate limits | Security tests pass |
| 4. Product | 5-6 | Accounts, management API, dashboard, replay, public pages | All App Flow paths work |
| 5. Deploy | 7-8 | EC2, HTTPS, domain, backups, logs, restore test | Release 1 live and launch gate complete |
| 6. Breaker | 9 | Circuit breaker | A down endpoint pauses and recovers |
| 7. Fairness | 10-11 | Round robin, in-flight limits | Fairness target measured |
| 8. Ordering | 12-13 | Streams, sequences, skip | Ordering tests pass with failures |
| 9. Proof | 14 | k6 load tests, before and after graph, README, two-region document | Every claim has evidence |

## Rules
- Small commits, tests with each feature.
- After each phase, explain its design aloud without notes. If you cannot, do not move on.
- Keep `docs/decisions.md`: choice, reason, alternative rejected.

## Risks
| Risk | Response |
|---|---|
| Falling behind | Release 1 goes on the resume; Release 2 one feature at a time |
| AWS cost | Budget alert before creating resources |
| Abuse of a public service | SSRF defence, rate limits, ability to disable accounts |
| Code you cannot explain | Rewrite it smaller |

## Resume line (fill only with measured values)
Built a webhook delivery platform (TypeScript, PostgreSQL, SQS, AWS) handling X events/sec at p95 Y ms, with no accepted events lost in worker crash tests.
