#!/usr/bin/env bash
# Backup/restore drill: dump the disposable test database, restore it into a
# scratch database, verify canonical invariants and measure the restore time.
# A successful backup command is not evidence of a valid backup (OPS-011).
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CONTAINER="${CB_TEST_CONTAINER:-cb-phase1}"
DB=company_brain_test
RESTORE_DB=company_brain_restore
DUMP=/tmp/cb-restore-drill.dump
cd "$ROOT"

start=$(date +%s%3N)
docker exec "$CONTAINER" pg_dump -U postgres -d "$DB" -Fc -f "$DUMP"
# A dump that cannot even be listed is not a backup: stop before restoring.
docker exec "$CONTAINER" pg_restore -l "$DUMP" >/dev/null
docker exec "$CONTAINER" dropdb -U postgres --if-exists "$RESTORE_DB"
docker exec "$CONTAINER" createdb -U postgres "$RESTORE_DB"
# Never mask restore errors: --exit-on-error aborts on the first SQL error and
# the script fails with it (OPS-011).
docker exec "$CONTAINER" pg_restore -U postgres -d "$RESTORE_DB" --exit-on-error "$DUMP"
restored_ms=$(( $(date +%s%3N) - start ))
echo "dump + restore took ${restored_ms} ms"

q() { docker exec "$CONTAINER" psql -U postgres -d "$RESTORE_DB" -Atq -v ON_ERROR_STOP=1 -c "$1"; }
original() { docker exec "$CONTAINER" psql -U postgres -d "$DB" -Atq -v ON_ERROR_STOP=1 -c "$1"; }

fail=0
check() { # name expected actual
  if [[ "$2" != "$3" ]]; then echo "FAIL  $1: expected $2, got $3"; fail=1; else echo "PASS  $1 ($3)"; fi
}

check "audit chain continuity (broken links)" 0 "$(q "
  SELECT count(*) FROM (
    SELECT prev_hash, lag(event_hash) OVER (ORDER BY seq) AS last_hash,
           row_number() OVER (ORDER BY seq) AS rn
      FROM audit_events
  ) links WHERE rn > 1 AND prev_hash IS DISTINCT FROM last_hash;")"

check "unvalidated constraints" 0 "$(q "SELECT count(*) FROM pg_constraint WHERE NOT convalidated;")"

check "invalid indexes" 0 "$(q "SELECT count(*) FROM pg_index WHERE NOT indisvalid;")"

check "approved items without an applicable APPROVE review" 0 "$(q "
  SELECT count(*) FROM knowledge_items i
  JOIN knowledge_revisions r ON r.revision_id = i.current_revision_id
  WHERE i.status = 'APPROVED' AND NOT EXISTS (
    SELECT 1 FROM reviews rv
     WHERE rv.target_type = 'KNOWLEDGE_REVISION' AND rv.target_id = i.knowledge_id
       AND rv.revision_id = r.revision_id AND rv.content_hash = r.content_hash
       AND rv.hash_algorithm = r.hash_algorithm
       AND rv.canonicalization_version = r.canonicalization_version
       AND rv.decision = 'APPROVE');")"

check "tables without forced RLS" 0 "$(q "
  SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname <> 'company_brain_migrations'
     AND NOT (c.relrowsecurity AND c.relforcerowsecurity);")"

for table in organizations users workspaces organization_members workspace_members knowledge_items knowledge_revisions reviews audit_events api_tokens; do
  check "row count $table" "$(original "SELECT count(*) FROM $table;")" "$(q "SELECT count(*) FROM $table;")"
done

docker exec "$CONTAINER" dropdb -U postgres --if-exists "$RESTORE_DB"
docker exec "$CONTAINER" rm -f "$DUMP"

if [[ $fail -ne 0 ]]; then
  echo "RESTORE DRILL FAILED"
  exit 1
fi
echo "RESTORE DRILL PASSED (measured restore time: ${restored_ms} ms)"
