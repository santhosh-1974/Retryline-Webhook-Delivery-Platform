#!/usr/bin/env bash
set -euo pipefail

: "${DATABASE_URL_MIGRATOR:?DATABASE_URL_MIGRATOR is required}"
: "${BACKUP_S3_BUCKET:?BACKUP_S3_BUCKET is required}"
: "${AWS_REGION:=ap-south-1}"

timestamp="$(date -u +%Y%m%dT%H%M%SZ)"
tmp_file="$(mktemp /tmp/retryline-backup-XXXXXX.dump)"
trap 'rm -f "$tmp_file"' EXIT

pg_dump --format=custom --no-owner --no-privileges "$DATABASE_URL_MIGRATOR" --file="$tmp_file"
aws s3 cp "$tmp_file" "s3://${BACKUP_S3_BUCKET}/pg_dump/retryline-${timestamp}.dump" --region "$AWS_REGION"
echo "Uploaded backup s3://${BACKUP_S3_BUCKET}/pg_dump/retryline-${timestamp}.dump"
