#!/usr/bin/env bash
# Point-in-time recovery drill on a throwaway PostgreSQL container.
# Base backup -> WAL archive -> "bad" change -> restore to before it.
# Proves PITR works; records a measured recovery time. Never touches dev data.
set -euo pipefail
CONTAINER=cb-pitr
IMAGE="${CB_PITR_IMAGE:-pgvector/pgvector:pg17}"
PORT=55437
PSQL() { docker exec -e PGPASSWORD=phase0 "$CONTAINER" psql -U postgres -Atq -v ON_ERROR_STOP=1 "$@"; }

cleanup() { docker rm -f "$CONTAINER" >/dev/null 2>&1 || true; }
trap cleanup EXIT

docker rm -f "$CONTAINER" >/dev/null 2>&1 || true
docker run -d --name "$CONTAINER" -e POSTGRES_PASSWORD=phase0 -e POSTGRES_DB=postgres \
  -p "${PORT}:5432" "$IMAGE" >/dev/null
for i in $(seq 1 60); do docker exec "$CONTAINER" pg_isready -U postgres >/dev/null 2>&1 && break; sleep 1; done

echo '== enable WAL archiving =='
docker exec -u postgres "$CONTAINER" mkdir -p /tmp/wal /tmp/drill
PSQL -c "ALTER SYSTEM SET archive_mode='on'"
PSQL -c "ALTER SYSTEM SET archive_command='test ! -f /tmp/wal/%f && cp %p /tmp/wal/%f'"
PSQL -c "ALTER SYSTEM SET archive_timeout='30s'"
docker restart "$CONTAINER" >/dev/null
for i in $(seq 1 60); do docker exec "$CONTAINER" pg_isready -U postgres >/dev/null 2>&1 && break; sleep 1; done

echo '== create data =='
PSQL -c "CREATE TABLE drill(v text)" -d postgres
PSQL -c "INSERT INTO drill VALUES ('before')" -d postgres

echo '== base backup =='
docker exec -u postgres "$CONTAINER" pg_basebackup -U postgres -D /tmp/drill/base -Fp -X stream -c fast >/dev/null

echo '== mark recovery target, then make changes that must not survive =='
sleep 1
TARGET=$(PSQL -c "SELECT now()::timestamp(0)" -d postgres)
sleep 1
PSQL -c "INSERT INTO drill VALUES ('bad')" -d postgres
SWITCHED=$(PSQL -c "SELECT pg_switch_wal()" -d postgres)
SEGMENT=$(PSQL -c "SELECT pg_walfile_name('${SWITCHED}')" -d postgres)
for i in $(seq 1 60); do
  docker exec "$CONTAINER" test -f "/tmp/wal/${SEGMENT}" && break; sleep 1
done
docker exec "$CONTAINER" test -f "/tmp/wal/${SEGMENT}" || { echo "WAL segment ${SEGMENT} was not archived"; exit 1; }

echo '== restore to before the bad change =='
start=$(date +%s%3N)
docker exec -u postgres "$CONTAINER" cp -a /tmp/drill/base /tmp/drill/restore
docker exec -u postgres "$CONTAINER" rm -f /tmp/drill/restore/postmaster.pid
docker exec -u postgres "$CONTAINER" sh -c "cat >> /tmp/drill/restore/postgresql.auto.conf <<'EOF'
restore_command = 'cp /tmp/wal/%f %p'
recovery_target_time = '${TARGET}'
recovery_target_action = 'promote'
EOF
touch /tmp/drill/restore/recovery.signal"
if ! docker exec -u postgres "$CONTAINER" pg_ctl start -D /tmp/drill/restore -o "-p 5433" -l /tmp/drill/restore.log -w >/dev/null; then
  echo 'restore failed; log:'
  docker exec "$CONTAINER" tail -30 /tmp/drill/restore.log || true
  exit 1
fi
for i in $(seq 1 30); do
  docker exec -e PGPASSWORD=phase0 "$CONTAINER" psql -U postgres -p 5433 -d postgres -Atq -c "SELECT 1" >/dev/null 2>&1 && break
  docker exec -e PGPASSWORD=phase0 "$CONTAINER" psql -U postgres -p 5433 -d postgres -Atq -c "SELECT pg_is_in_recovery()" >/dev/null 2>&1 || sleep 1
done
elapsed_ms=$(( $(date +%s%3N) - start ))

before=$(docker exec -e PGPASSWORD=phase0 "$CONTAINER" psql -U postgres -p 5433 -d postgres -Atq -c "SELECT count(*) FROM drill WHERE v='before'")
bad=$(docker exec -e PGPASSWORD=phase0 "$CONTAINER" psql -U postgres -p 5433 -d postgres -Atq -c "SELECT count(*) FROM drill WHERE v='bad'")

echo "recovered rows: before=$before bad=$bad (target ${TARGET})"
if [[ "$before" != "1" || "$bad" != "0" ]]; then
  echo "PITR DRILL FAILED"
  docker exec "$CONTAINER" tail -20 /tmp/drill/restore.log || true
  exit 1
fi
echo "PITR DRILL PASSED (measured recovery: ${elapsed_ms} ms)"
