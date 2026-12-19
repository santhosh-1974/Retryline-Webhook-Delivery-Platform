# Two-Region Active-Standby Architecture Design

Retryline currently targets a single EC2 deployment in `ap-south-1` (Mumbai) with all four services (`ingestion-api`, `management-api`, `scheduler`, `worker`) sharing one PostgreSQL database. This document captures the two-region active-standby design required to survive an AWS region outage and explains the trade-offs around PostgreSQL replication lag, failover criteria, duplicate deliveries, and monthly cost.

## 1. Primary and Standby Architecture

- **Primary region (`ap-south-1`, Mumbai):** Serves live traffic through Route 53 DNS (`api.retryline...`, `app.retryline...`) -> ALB / Caddy -> `ingestion-api` and `management-api`, backed by the Primary PostgreSQL instance, Primary Redis, and regional SQS queue (`retryline-deliveries`). The `scheduler` and `worker` processes run continuously in the primary region.
- **Standby region (`ap-southeast-1`, Singapore):** Runs a **pilot-light / warm standby**:
  - **PostgreSQL cross-region streaming read replica** continuously replaying WAL from the primary region.
  - **Pre-provisioned SQS queue and Redis instance** (idle in standby until promotion).
  - **Pre-built container images** for `ingestion-api`, `management-api`, `scheduler`, and `worker` (and static `web` bundle) ready to start or scaled to 0/1 warm task with health checks disabled on standby until failover.
  - **Encrypted secret key (`SIGNING_KEY_ENCRYPTION_KEY`) and database credentials** replicated in AWS Secrets Manager / SSM across both regions so the standby worker can immediately decrypt `endpoints.secret_encrypted` and sign webhooks without rotating every customer secret.

```
[Producers / UI]
       |
  Route 53 (Failover DNS + Health Checks)
       |
       +----------------------------+----------------------------+
       | Primary (Active)                                        | Standby (Pilot-Light)
       v                                                         v
[ap-south-1 Mumbai]                                       [ap-southeast-1 Singapore]
  Caddy -> ingestion-api, management-api                    Standby container stack (scaled down / warm)
  scheduler + worker                                        Standby SQS queue + Standby Redis
  PostgreSQL Primary  ==== WAL async streaming ====>        PostgreSQL Cross-Region Replica
```

## 2. PostgreSQL Replication Lag (Async vs Sync)

- **Why async replication is required across regions:**
  - Mumbai (`ap-south-1`) to Singapore (`ap-southeast-1`) round-trip network latency is roughly 60 ms to 90 ms.
  - Synchronous commit (`synchronous_commit = remote_apply` or `on`) across regions forces every `POST /v1/events`, scheduler lease claim, and worker delivery attempt commit to block for cross-region RTT plus replica WAL flush. At 100 events/s with multi-statement transactions, synchronous cross-region commits directly breach the 200 ms p95 ingestion target and tie primary availability to inter-region network stability.
- **Chosen mode: Asynchronous streaming replication (`async`):**
  - Primary commits locally with low latency.
  - Normal steady-state replication lag is typically under 1 to 2 seconds (`RPO ~ 1-5 s` under normal load, higher during large write bursts).
  - **Important consequence:** Events ingested in the last seconds before an ungraceful primary failure (`POST /v1/events` returned `202` locally before WAL reached Singapore) can be lost (`RPO > 0`), and delivery completion commits made just before crash can replay after promotion.

## 3. Failover Decision Criteria

Automatic instant DNS failover on transient network blips risks split-brain and silent data loss. Retryline uses **gated failover** based on multi-signal verification:

1. **Trigger conditions (all must hold for >= 60 seconds):**
   - Route 53 external health checks on `/readyz` fail from >= 3 probe locations AND
   - Primary region shows sustained EC2/RDS unavailability or AWS regional control-plane incident (distinguishing an app bug from a true region/AZ loss).
2. **Fencing the old primary before promoting standby:**
   - Revoke primary ingress (update Route 53 health/weighted record or target group) and stop primary `scheduler` and `worker` (or isolate security group egress/DB access) so the old primary cannot keep claiming or delivering webhooks if connectivity returns.
3. **Standby promotion steps:**
   - Record final visible LSN and `pg_last_xact_replay_timestamp()` on the standby replica for incident audit.
   - Promote the Singapore PostgreSQL replica to read-write (`pg_promote()` / RDS Promote Read Replica).
   - Start `scheduler`, `worker`, `ingestion-api`, and `management-api` pointed at the promoted PostgreSQL primary, standby Redis, and standby SQS queue.
   - Cut DNS/ALB traffic to `ap-southeast-1` (`TTL = 30-60 s`). Total `RTO` is typically 3 to 10 minutes for automated runbook execution (longer if manual approval is required).
4. **Failback:** Wait until `ap-south-1` is healthy, attach a fresh replica in Mumbai from the active Singapore primary, drain/verify lag < 1 s, schedule a brief maintenance cutover, fence Singapore writers, and promote Mumbai back.

## 4. Duplicate Deliveries After Failover

Even with **at-most-once per scheduler lease** under normal operation, failover can produce **duplicate deliveries** for two reasons:

1. **WAL replication lag on worker commits:**
   - Worker 1 in `ap-south-1` sends a `POST` to the customer endpoint, receives `200 OK`, and commits `status = 'succeeded'` to local Postgres right before the region dies, before that commit's WAL record reaches `ap-southeast-1`.
   - After promotion in `ap-southeast-1`, that delivery row is still `pending` or `queued` with an expired lease. The standby `scheduler` recovers the lease (recording `'unknown'`) and claims/delivers the webhook a second time.
2. **In-flight HTTP attempts during crash:**
   - Even within one region, a worker can crash after sending the HTTP request and before committing.
   - Every Retryline webhook includes a stable `Webhook-Id` header equal to the event ID (`evt_...`). Customers are explicitly documented to deduplicate using `Webhook-Id`.
3. **Idempotency key edge window:**
   - If a producer received `202` in `ap-south-1` right before region failure and that WAL transaction never reached standby, a producer retry with the same `Idempotency-Key` in `ap-southeast-1` will be treated as a new event and delivered cleanly (or rejected if the WAL record did replicate with the same `request_hash` -> returns existing `202`).
4. **Ordered stream behavior on failover:**
   - Strict head-of-line order preserves sequence based on database `seq` and `status`. If the head delivery's `'succeeded'` commit failed to replicate, the standby re-delivers that item first (duplicate) before unlocking subsequent `seq` items, preserving at-least-once in-order semantics without skipping messages.

## 5. AWS Monthly Cost Estimate

Approximate baseline pricing in `ap-south-1` / `ap-southeast-1` (on-demand USD estimates, excluding customer webhook bandwidth spikes; verify current rates in the AWS Pricing Calculator):

### Single-Region Production (Current Baseline)

| Component | Sizing | Approx. Monthly Cost (USD) |
| --- | --- | --- |
| Compute (1x EC2 or 2x small nodes for API + worker + Caddy) | `1x t4g.small` (2 vCPU, 2 GB) or `1x t4g.medium` | \$12 to \$25 |
| Managed PostgreSQL (RDS Single-AZ or self-hosted EBS) | `db.t4g.micro` / `20 GB gp3` | \$15 to \$20 (or \$2 EBS if self-hosted) |
| Managed Redis (or local container on EC2) | `cache.t4g.micro` (or \$0 local) | \$0 to \$12 |
| Amazon SQS (Standard Queue) | ~10M requests/mo | ~\$4 |
| Snapshots / S3 backups (30-day custom dumps + WAL) | `20 GB` | ~\$1 |
| **Total Single-Region** | | **~\$18 (single EC2) to \$62 (managed RDS+Redis)** |

### Two-Region Active-Standby Addition

| Component | Sizing | Approx. Monthly Cost (USD) |
| --- | --- | --- |
| Cross-region RDS PostgreSQL Read Replica (`ap-southeast-1`) | `db.t4g.small` + `20 GB gp3` | ~\$28 to \$35 |
| Cross-region VPC peering / WAL data transfer | ~20 to 100 GB/mo @ ~\$0.02–\$0.09/GB | \$2 to \$9 |
| Pilot-light standby EC2 (`t4g.small`, stopped until failover, EBS only) or warm `t4g.micro` | EBS `20 GB` (stopped) / warm node | \$2 (pilot-light) to \$15 (warm) |
| Standby Redis (pilot-light or provisioned) + SQS idle | `cache.t4g.micro` | \$0 (spin up on failover) to \$12 |
| Route 53 Hosted Zone + 2 Health Checks | Failover routing | ~\$2 |
| **Estimated Two-Region Total** | | **~\$75 to \$135 / month** |
