#!/usr/bin/env bash
set -euo pipefail

: "${DATABASE_URL_MIGRATOR:?DATABASE_URL_MIGRATOR is required}"
: "${BACKUP_FILE:?BACKUP_FILE path to .dump file is required}"

restore_db="retryline_restore_check_$(date -u +%s)"
base_url="${DATABASE_URL_MIGRATOR%/*}"
admin_url="${base_url}/postgres"
restore_url="${base_url}/${restore_db}"

cleanup() {
  psql "$admin_url" -v ON_ERROR_STOP=1 -c "drop database if exists ${restore_db};" >/dev/null 2>&1 || true
}
trap cleanup EXIT

psql "$admin_url" -v ON_ERROR_STOP=1 -c "create database ${restore_db};"
pg_restore --no-owner --no-privileges --dbname="$restore_url" "$BACKUP_FILE"

table_count="$(psql "$restore_url" -At -c "select count(*) from pg_tables where schemaname = 'public';")"
echo "Restored ${table_count} tables into ${restore_db}"
test "$table_count" -ge 9
