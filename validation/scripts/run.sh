#!/usr/bin/env bash
# Phase 0 validation runner. Disposable local PostgreSQL only.
# Usage: scripts/run.sh [--teardown]
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DB=company_brain
RESTORE_DB=company_brain_restore
CONTAINER=cb-phase0
PORT=55432

cd "$ROOT"
mkdir -p reports

docker rm -f "$CONTAINER" >/dev/null 2>&1 || true
docker run -d --name "$CONTAINER" \
  -e POSTGRES_PASSWORD=phase0 -e POSTGRES_DB="$DB" \
  -p "${PORT}:5432" postgres:17-alpine >/dev/null

for i in $(seq 1 30); do
  docker exec "$CONTAINER" pg_isready -U postgres -d "$DB" >/dev/null 2>&1 && break
  sleep 1
done

run_file() {
  local f="$1" db="${2:-$DB}" log
  log="reports/$(basename "$f").log"
  if docker exec -i "$CONTAINER" psql -U postgres -d "$db" -v ON_ERROR_STOP=1 < "$f" > "$log" 2>&1; then
    echo "PASS  $f"
  else
    echo "FAIL  $f (see $log)"
    tail -20 "$log"
    exit 1
  fi
}

echo "== load =="
run_file sql/schema.sql
run_file sql/90-validation-setup.sql
run_file sql/91-validation-helpers.sql
run_file fixtures/company.sql

echo "== critical gates =="
for t in tests/01-structure-and-rls.sql tests/02-approval-and-idempotency.sql \
         tests/03-entity-bitemporal-evidence-erasure.sql tests/04-jobs-and-audit.sql; do
  run_file "$t"
done

echo "== transaction pooler =="
bash tests/06-pgbouncer-isolation.sh

echo "== backup and restore =="
docker exec "$CONTAINER" pg_dump -U postgres -d "$DB" -Fc -f /tmp/cb-phase0.dump
docker exec "$CONTAINER" dropdb -U postgres --if-exists "$RESTORE_DB"
docker exec "$CONTAINER" createdb -U postgres "$RESTORE_DB"
docker exec "$CONTAINER" pg_restore -U postgres -d "$RESTORE_DB" /tmp/cb-phase0.dump >/dev/null
run_file tests/05-backup-restore.sql "$RESTORE_DB"

echo "ALL PHASE 0 GATES PASSED"

if [[ "${1:-}" == "--teardown" ]]; then
  docker rm -f "$CONTAINER" >/dev/null
  echo "container removed"
else
  echo "container $CONTAINER left running for inspection; remove with docker rm -f $CONTAINER"
fi
