# Deployment Runbook (Single EC2 + Caddy HTTPS + S3 Backups)

## 1. Before creating AWS resources
1. Open the AWS Billing console and create an AWS Budget alert (for example, monthly threshold USD 10) with email notifications before provisioning any EC2, SQS, or S3 resources.
2. Create an IAM role for the EC2 instance with permissions limited to:
   - `sqs:SendMessage`, `sqs:ReceiveMessage`, `sqs:DeleteMessage`, `sqs:GetQueueAttributes`, `sqs:GetQueueUrl`, `sqs:CreateQueue` for the `retryline-deliveries` and `retryline-deliveries-dlq` queues in `ap-south-1`.
   - `s3:PutObject`, `s3:GetObject`, `s3:ListBucket` on your backup S3 bucket.

## 2. Provision AWS resources (`ap-south-1`)
1. Create an SQS queue `retryline-deliveries` (visibility timeout 60 s) with a DLQ `retryline-deliveries-dlq` (maxReceiveCount 5).
2. Create a private S3 bucket for nightly `pg_dump` backups with lifecycle expiry after 30 days.
3. Launch one Ubuntu 24.04 EC2 instance (e.g. `t4g.small` or `t3.small`) with the IAM instance profile attached. Allow inbound TCP `22` (your IP only), `80`, and `443` in the security group. Do not expose ports `3001` to `3004`, `5432`, or `6379` publicly.
4. Point your custom domain `A` record to the EC2 public IP.

## 3. Configure and start Retryline on EC2
1. Install Docker Engine, Docker Compose plugin, PostgreSQL client (`postgresql-client`), and AWS CLI on EC2.
2. Clone this repository and create `.env` from `.env.example` with:
   - `NODE_ENV=production`
   - `APP_DOMAIN=your-domain.example`
   - `APP_ORIGIN=https://your-domain.example`
   - `COOKIE_SECURE=true`
   - `ALLOW_INSECURE_TARGETS=false`
   - Strong random passwords for `POSTGRES_PASSWORD` and `DB_PASSWORD_*`
   - 32-byte hex `SIGNING_KEY_ENCRYPTION_KEY` (`openssl rand -hex 32`)
   - `SQS_REGION=ap-south-1` and `SQS_QUEUE_URL=https://sqs.ap-south-1.amazonaws.com/.../retryline-deliveries`
   - `BACKUP_S3_BUCKET=your-backup-bucket`
3. Start database and apply migrations + service role passwords:
   ```bash
   docker compose -f deploy/docker-compose.prod.yml up -d postgres redis
   docker compose -f deploy/docker-compose.prod.yml run --rm ingestion-api node packages/db/dist/migrate.js
   docker compose -f deploy/docker-compose.prod.yml run --rm ingestion-api node packages/db/dist/sync-roles.js
   ```
4. Build and start all services and Caddy HTTPS:
   ```bash
   docker compose -f deploy/docker-compose.prod.yml up -d --build
   ```

## 4. Nightly backups and restore verification
Schedule `deploy/backup.sh` via cron at `02:00 UTC` daily:
```cron
0 2 * * * set -a; . /opt/retryline/.env; set +a; /opt/retryline/deploy/backup.sh >> /var/log/retryline-backup.log 2>&1
```
Download one backup file from S3 and run `BACKUP_FILE=/tmp/latest.dump ./deploy/restore-test.sh` to verify the restore end-to-end.

## 5. Launch gate checklist
- Custom domain connected with HTTPS via Caddy
- Favicon (`favicon.svg` and `favicon-180.png`) served
- Privacy Policy (`/privacy`) and Terms (`/terms`) reviewed with real contact email
- `/metrics` verified unreachable publicly (returns `403`)
- Restore test passed
