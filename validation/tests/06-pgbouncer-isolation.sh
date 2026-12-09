#!/usr/bin/env bash
# Interleaved multi-tenant transactions through PgBouncer transaction pooling.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
POOL=cb-pgbouncer
cleanup() { docker rm -f "$POOL" >/dev/null 2>&1 || true; }
trap cleanup EXIT
cleanup
docker run -d --name "$POOL" --network container:cb-phase0 \
  -e DATABASE_URL='postgres://cb_login:phase0@127.0.0.1:5432/company_brain' \
  -e AUTH_TYPE=plain -e POOL_MODE=transaction -e LISTEN_PORT=6432 \
  -e UNIX_SOCKET_DIR=/tmp -e DEFAULT_POOL_SIZE=2 -e MAX_CLIENT_CONN=20 \
  edoburu/pgbouncer:v1.24.1-p1 >/dev/null
for i in $(seq 1 30); do
  docker exec cb-phase0 pg_isready -h 127.0.0.1 -p 6432 -U cb_login -d company_brain >/dev/null 2>&1 && break
  sleep 1
done
run_check() {
  local org="$1" actor="$2" expected="$3"
  docker exec -e PGPASSWORD=phase0 cb-phase0 psql -h 127.0.0.1 -p 6432 -U cb_login \
    -d company_brain -v ON_ERROR_STOP=1 -q \
    -v v_org="$org" -v v_actor="$actor" -v v_expected="$expected" \
    -f /dev/stdin < "$ROOT/tests/06-pool-context.sql" >/dev/null
}
A=aaaaaaaa-0000-4000-8000-000000000001
B=bbbbbbbb-0000-4000-8000-000000000001
CAROL=30000000-0000-4000-8000-000000000001
EVE=90000000-0000-4000-8000-000000000001
for i in $(seq 1 10); do
  run_check "$A" "$CAROL" 7
  run_check "$B" "$EVE" 0
done
echo "PASS  tests/06-pgbouncer-isolation.sh (20 interleaved transactions)"
