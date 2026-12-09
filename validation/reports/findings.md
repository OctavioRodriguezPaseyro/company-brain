# Phase 0 findings

**Phase 0.1 status:** `P0-001`…`P0-010` are corrected in the authoritative design artifact (`docs/design/03-POSTGRESQL-SCHEMA.md §18`) and the executable schema is regenerated from it. `P0-011` is explicitly accepted as a threat-model boundary in `docs/design/05 §3.6`. The original Phase 0 report is preserved at `phase0-report.md`.


Design documents are frozen. Defects found by applying the extracted DDL to PostgreSQL 17 are corrected in `validation/sql/schema.sql` only. This file is the design delta that must be applied in a controlled update after validation.

## Structural defects in the design artifact

| ID | Severity | Location | Defect | Validation correction |
|---|---|---|---|---|
| `P0-001` | BLOCKER | `03 §13` | Only `organizations` and `audit_events` actually have `ENABLE`/`FORCE ROW LEVEL SECURITY`; the design says all tenant tables are covered | `90-validation-setup.sql` enables/forces RLS on every tenant table |
| `P0-002` | BLOCKER | `03 §4` | `UNIQUE (organization_id, lower(email))` is invalid table-constraint syntax | Replaced with `CREATE UNIQUE INDEX uq_users_email ...` plus `CHECK (email = lower(email))` |
| `P0-003` | BLOCKER | `03 §5` | `CHECK` constraints using `ARRAY(SELECT jsonb_array_elements_text(...))` are illegal (subquery in CHECK) — both grant tables | Replaced with `permissions ? 'approve' OR ...` |
| `P0-004` | BLOCKER | `03 §6, §8` | Partial `UNIQUE (...) WHERE ...` inside `CREATE TABLE` is invalid — sources and revision proposal keys | Replaced with partial unique indexes |
| `P0-005` | BLOCKER | `03 §8` | Trailing commas before `)` in `sources`, `knowledge_revisions` and its unique constraint | Removed |
| `P0-006` | MAJOR | `03 §9` | Notification dedupe index uses `date_trunc('day', created_at)`, which is not IMMUTABLE | Index dropped from validation; design needs a generated immutable column or application-level dedupe |
| `P0-007` | MAJOR | `03 §11` | `can_read_target(from_kind, from_id)` passes `endpoint_kind` to a `text` parameter | Cast to `::text` |
| `P0-008` | BLOCKER | `03 §12` | Audit hash expression had mismatched parentheses and called `encode(bytea)` without an algorithm | Rewritten as `encode(digest(convert_to(...),'sha256'),'hex')` |

## Defects found while executing the gates

| ID | Severity | Defect | Resolution / implication |
|---|---|---|---|
| `P0-009` | MAJOR | `is_system_hook()` returned `NULL` when `app.system_hook` was unset, because `NULL = 'on'` is not false. A forged `SYSTEM` actor could pass checks that expected boolean false | Validation function uses `coalesce(...,'')`. Design should adopt the same |
| `P0-010` | MAJOR | RLS `WITH CHECK` on `reviews` blocks inserting a review for a not-yet-visible target (`can_read_target` cannot see the new row) | Validation inserts such rows as a privileged fixture writer. Design relies on the server-side review helper; that contract must be explicit |
| `P0-011` | MAJOR (security limit) | A forged `SYSTEM` actor that supplies a real `actor_id` can still read that user's personal workspace. PostgreSQL GUC identity is an application assertion, not proof | No DB fix is possible. API must verify credential → identity before setting context. Documented as challenge A |
| `P0-012` | MINOR | Validation-only helper bugs found and fixed: `resolve_alias` filtered candidates by workspace before ambiguity detection; `approve_revision` passed a revision ID where a workspace ID was expected | Both were validation implementations, not design defects |

## Limitations of this validation

- Crypto-shredding is tested structurally (ciphertext, wrapped DEK, key ID, tombstone) with a local key stub. Real KMS destruction and backup key invalidation are Phase 8 work.
- Restore test verifies full dump/restore, not point-in-time recovery or backup encryption.
- Audit chain is verified over the fixture; tamper resistance against a table owner or superuser is **not** claimed (challenge B).
- No Vouch integration was used or required (see `vouch-ci-consideration.md`).

## Fixture-authoring corrections (not design defects)

- `sources.created_by_id`, `entities.created_by_id`, `entity_aliases.created_by_id` are NOT NULL and were initially omitted.
- `review_tasks.status = 'PENDING_REVIEW'` is not in its enum; used `CREATED`/`ASSIGNED`.
- Bytea literals must be valid hex (`\x00c1ff`, not `\x00cipher`).

## Load status

| Artifact | Result |
|---|---|
| `sql/schema.sql` | Applied successfully to PostgreSQL 17 |
| `sql/90-validation-setup.sql` | Applied successfully |
| `sql/91-validation-helpers.sql` | Applied successfully |
| `fixtures/company.sql` | Loaded successfully |

No production database was touched. Container `cb-phase0` is disposable.
