# Phase 0 — Design validation report

**Environment:** disposable Docker container `cb-phase0`, PostgreSQL 17.12, database `company_brain`.
**Method:** `scripts/run.sh` applies the extracted DDL, creates a least-privilege runtime role, loads the deterministic synthetic company, runs four gate files, then dumps/restores into a second database and runs a fifth gate.
**Result:** **ALL PHASE 0 GATES PASSED** (`reports/run.log`). No application code was written; no production system was touched.

## Gate results

| Gate | What it proved | Result |
|---|---|---|
| G1 | Every tenant table has RLS enabled and forced | PASS |
| G2 | Cross-tenant sources and knowledge invisible under org context | PASS |
| G3 | Personal workspace invisible to another org user | PASS |
| G4 | SQL-injection string in a query parameter cannot cross tenant boundary | PASS |
| G5 | Personal workspace owner can see own note | PASS |
| G6 | Forged `SYSTEM` without `app.system_hook` cannot approve or read other users' items | PASS |
| G7 | Approval applicable only to exact hash/revision; tampered-hash approval inapplicable | PASS |
| G8 | CAS approval succeeds once; second approval with stale expected revision returns `STALE_REVISION` | PASS |
| G9 | Agent cannot approve another user's proposal | PASS |
| G10 | Idempotency replay returns stored status; fingerprint conflict rejected | PASS |
| G11 | Aliases resolve; ambiguous alias creates two candidates and no merge | PASS |
| G12 | Bitemporal queries separate historical belief from current knowledge | PASS |
| G13 | Evidence marked `REQUIRES_VERIFICATION` does not flip approved knowledge to false | PASS |
| G14 | Personal revision has ciphertext + wrapped DEK + key ID; plaintext column is tombstone; destroying key reveals nothing; company knowledge survives | PASS |
| G15 | `FOR UPDATE SKIP LOCKED` claims distinct jobs; expired lease requeues and records a `LEASE_EXPIRED` run | PASS |
| G16 | Audit UPDATE/DELETE rejected; hash chain links `prev_hash` to prior `event_hash` | PASS |
| G17 | Dump/restore preserves knowledge, revisions, evidence, reviews, audit and RLS | PASS |

## Responses to the owner's three challenges

**A — RLS identity authenticity.** Verified: permissions are derived from DB state, `SYSTEM` requires an internal-only hook, and a forged `SYSTEM` context is denied. **Not proven:** a compromised application that can set arbitrary GUCs can still assert a different `actor_id`. PostgreSQL cannot distinguish an honest assertion from a forged one; the API must verify credential → identity before opening the transaction. Recorded as `P0-011`. Pooling was reviewed structurally (`SET LOCAL` only) but not exercised under a connection pooler. This remains an open validation item.

**B — Immutable audit history.** The chain protects against ordinary application users and compromised application credentials: DML triggers reject updates/deletes and RLS restricts reads. It does **not** protect against a database owner, superuser or infrastructure administrator who can drop triggers or recompute the entire chain. No external anchoring is specified. That guarantee is explicitly not claimed; a future design decision is needed if it is required.

**C — Phase 4 versus Phase 5.** Confirmed: the review path (`review_tasks`, `reviews`, CAS approval) exists in the frozen schema and was exercised in G7–G9. Phase 4 can expose proposal tools into a working human review queue; no deferred Phase 5 capability is required to process those proposals.

## Consequence for the design document

The design documents are frozen as instructed, but applying the DDL exposed structural defects that remain in `docs/design/03-POSTGRESQL-SCHEMA.md`. They are listed in `findings.md` (`P0-001`…`P0-010`). The validation SQL carries the corrections. A controlled design update is required before implementation so the canonical document and the validated schema agree.

## Decision state

| Activity | Decision |
|---|---|
| Preserve/freeze current design | DONE |
| Phase 0 PostgreSQL validation | PASSED |
| Apply mechanical SQL corrections to the frozen design | OPEN (`findings.md`) |
| Pooler-based context isolation test | OPEN |
| Vouch CI feasibility evaluation | NOT STARTED (separate, non-blocking) |
| Full application implementation | NOT YET |
| Production deployment | NO-GO |
| Vouch repository/lifecycle reuse | NONE | 
