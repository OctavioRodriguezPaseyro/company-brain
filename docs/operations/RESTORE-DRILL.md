# Restore drill evidence

`scripts/restore-drill.sh` dumps the disposable database, restores it into a
scratch database, verifies canonical invariants and measures the time. Run it
against the test database; it never touches production data.

## Latest run (2026-12-23, local PostgreSQL 17.12)

```
dump + restore took 2891 ms
PASS  audit chain continuity (broken links) (0)
PASS  unvalidated constraints (0)
PASS  invalid indexes (0)
PASS  approved items without an applicable APPROVE review (0)
PASS  tables without forced RLS (0)
PASS  row count organizations (2)
PASS  row count users (19)
PASS  row count workspaces (12)
PASS  row count organization_members (19)
PASS  row count workspace_members (10)
PASS  row count knowledge_items (227)
PASS  row count knowledge_revisions (240)
PASS  row count reviews (151)
PASS  row count audit_events (925)
PASS  row count api_tokens (34)
RESTORE DRILL PASSED (measured restore time: 2891 ms)
```

## What this proves and what it does not

Proved: the dump is restorable, and the restored copy has an unbroken audit
chain, valid constraints and indexes, forced RLS everywhere, no approved item
without an applicable review, restored permissions, and identical row counts.

Not proved: the 4 h RTO target (`OQ-011`) for production data volume - this
database is tiny. The 2.9 s figure is a floor and a regression signal, not an
RTO estimate. True PITR (WAL archive + point-in-time replay, e.g. pgBackRest)
is still Phase 8 work; this drill is logical backup/restore.

## Reproduce

```sh
bash scripts/prepare-test-db.sh   # any current test database
bash scripts/restore-drill.sh
```
