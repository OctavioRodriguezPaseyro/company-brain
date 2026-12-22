# Phase 1 status report — 2026-12-22

**Charter:** `phase1-implementation.md` (granted 2026-12-09).
**Baseline:** Phase 0.1 commit `bb2e25c`; revalidated in this session.
**Status: IN PROGRESS.** Phase 1 is not complete. This report separates what is
specified, implemented, executed and passed, per charter §6.

## 1. Acceptance criteria

Executed with `npx vitest run` (65 tests, all passing) against real PostgreSQL 17.
Additional suites beyond the ACs: `token_management.test.ts` (charter item 4),
`security_reviews.test.ts` and `modify_review.test.ts` (charter item 10), and
`review_idempotency.test.ts` (charter item 12).

| AC | Criterion | Implementation | Executed | Passed | Test |
|---|---|---|---|---|---|
| AC-1 | Migrations apply cleanly from the canonical schema | yes | yes | yes | `tests/integration/ac01_migrations.test.ts` |
| AC-2 | Unauthenticated rejected; identity from verified token only | yes | yes | yes | `ac02_auth.test.ts` |
| AC-3 | Contributor proposal with evidence appears in queue | yes | yes | yes | `ac03_proposal_queue.test.ts` |
| AC-4 | Reviewer sees exact hash/content; approval bound to it | yes | yes | yes | `ac04_approval.test.ts` |
| AC-5 | Tampered hash / stale revision refused | yes | yes | yes | `ac04_approval.test.ts` |
| AC-6 | Agent/non-reviewer cannot approve; no default self-approval | yes | yes | yes | `ac04_approval.test.ts` |
| AC-7 | Cross-tenant/workspace/personal reads return no data | yes | yes | yes | `ac07_rls.test.ts` |
| AC-8 | Idempotency replay and conflict | proposal path | yes | yes | `ac08_idempotency.test.ts` |
| AC-9 | Alias resolution returns exactly one; ambiguity never merges | yes | yes | yes | `ac09_entities.test.ts` |
| AC-10 | Lexical search: approved/authorized, provenance, bitemporal | yes | yes | yes | `ac10_search.test.ts` |
| AC-11 | Audit append-only and hash-chained | yes | yes | yes | `ac11_audit.test.ts` |
| AC-12 | Retrieval without any AI provider | yes | yes | yes | `ac12_no_ai.test.ts` |
| AC-13 | All Phase 0.1 gates still pass | n/a (baseline) | yes | yes | `validation/scripts/run.sh` (2026-12-22) |

## 2. Charter scope: implemented vs remaining

Implemented: items 1–6, 8–14 (see §1 for the API), including the full review
decision set (`approve`, `reject`, `modify`, `quarantine`, `release`), token
issuance, rotation (issue replacement, then revoke predecessor) and revocation
(`POST/GET/DELETE /v1/tokens`; revocation is effective on the next request),
and idempotency for both proposal and review operations (optional
`Idempotency-Key`).

Remaining:

1. **Item 7 (relationships):** the `knowledge_relationships` table exists and is
   protected, but no Phase 1 endpoint creates relationship records yet.

No exclusion-list capability has been introduced. No production deployment was made.

## 3. Defects found and fixed in this session

Each fix is a forward migration or an application change; the frozen baseline was not edited.

| ID | Defect | Fix |
|---|---|---|
| `P1-001` | `SET LOCAL ... = $1` is invalid SQL; every authenticated request failed | `set_config(..., true)` in `src/db.ts` |
| `P1-002` | Runtime could not insert `knowledge_revisions`, `review_tasks`, `reviews` or `audit_events`: baseline policies expressed only row visibility | Forward migration `002_runtime_write_paths` adds INSERT policies that restate the authorization rules; no SELECT policy relaxed, no BYPASSRLS added |
| `P1-003` | `INSERT ... RETURNING` is filtered through the SELECT policy, so a new revision/review was unreadable to itself | UUIDs generated application-side; no `RETURNING` on those inserts |
| `P1-004` | Content hash included a random claim row id, so identical requests hashed differently and idempotency conflicted | Canonical content is semantic only |
| `P1-005` | Audit chain trigger read the previous event as the caller; without `audit` permission the chain silently forked per actor | `write_audit_event()` is `SECURITY DEFINER`; chain continuity is tested across actors |
| `P1-006` | An audit-permitted actor could insert events attributed to someone else | Restrictive insert policy requires attribution to the verified identity |
| `P1-007` | Personal-workspace items were rejected by RLS (owner column unset) | `owner_user_id` recorded for `PERSONAL` scope |
| `P1-008` | Array query parameters (`types`, `statuses`) could never parse | Comma-separated preprocessing |
| `P1-009` | `GET /v1/knowledge/{id}` selected non-existent item columns; conflict lookup used the wrong id kind | Corrected queries |
| `P1-010` | Internal errors were returned with no server-side trace | Errors logged server-side only; clients still see `INTERNAL_ERROR` |
| `P1-011` | Two INSERT policies compared a column to itself (unqualified column shadowed by the inner table), authorizing any readable row instead of the target row | Policies rewritten with qualified outer references (migration 004) |
| `P1-012` | Test-database setup only worked on a cluster where the Phase 0 validation had already created `app_runtime` and its grants | `scripts/prepare-test-db.sh` provisions the runtime role itself; verified against a fresh PostgreSQL 17 container (65/65 tests) |

## 4. Recorded deviations

1. **`P0-010`:** the design requires `reviews` inserts to go through a SECURITY
   DEFINER `create_review()` helper. This deployment has no role that may bypass
   RLS (03 §1, 05 §security), so a definer-owned helper would be subject to the
   same `FORCE ROW LEVEL SECURITY` policies. The insert is instead constrained by
   an INSERT policy that enforces the same contract: reviewer identity equals the
   verified actor, decision permission, pending revision, and exact
   hash/algorithm/canonicalization binding. Recorded here as a deliberate
   deviation from the mechanism, not from the rule.
2. The `approval_helper` GUC guard on `knowledge_items.current_revision_id` is an
   application-level guard, not a security boundary; the review binding and CAS
   are enforced by the API transaction and tested.
3. PgBouncer and backup/restore remain Phase 0.1 baseline gates; Phase 1 did not
   add pooler concurrency testing.

## 5. Evidence

- `npx vitest run`: 15 files, 65 tests, 65 passed (2026-12-22).
- `npm run typecheck`: clean.
- `validation/scripts/run.sh`: ALL PHASE 0 GATES PASSED (2026-12-22).
