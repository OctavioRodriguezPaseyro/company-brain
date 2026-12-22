# Phase 2 status report - 2026-12-22

**Charter:** `phase2-implementation.md` (granted 2026-12-22).
**Plan:** `roadmap/phase-02-ingestion-plan.md`.
**Status: IN PROGRESS.** Slices S1-S3 implemented; S4-S11 remain.

## 1. Executed and passed

`npx vitest run`: 19 files, 90 tests, all passing against real PostgreSQL 17.
`npm run typecheck`: clean.

| Slice | What landed | Tests |
|---|---|---|
| S1 Ingestion persistence | `src/services/ingestion.ts`: raw-byte hashing (`RAW-v1`), duplicate no-op with `ingest.duplicate` audit, revision numbering, supersession, per-source advisory lock for concurrent ingests, workspace scope via RLS | `ingestion.test.ts` (6) |
| S2 Job catalog and worker | `src/services/jobs.ts` (idempotent enqueue, `FOR UPDATE SKIP LOCKED` claim, backoff, lease reaper, savepoint-isolated handler), `src/worker.ts` + `npm run worker` | `jobs.test.ts` (7) |
| S3 Connector contract | `src/connectors/types.ts` (normative 06 §2), `errors.ts` (safe taxonomy), `manual.ts` (manual/text), conformance kit in `tests/support/`, shared text module `src/text.ts` | `connectors.test.ts` (5) |

## 2. Defects found and fixed

| ID | Defect | Fix |
|---|---|---|
| `P2-001` | `job_runs` is immutable by trigger, but the worker updated run rows after the fact | One immutable run row per attempt, written when the attempt ends (`SUCCESS`, `FAILURE`, `LEASE_EXPIRED` from the reaper) |
| `P2-002` | Concurrent identical ingests could let the loser supersede the winner's revision | Transaction-scoped advisory lock per source; concurrency test proves one revision |
| `P2-003` | Job and relationship status updates reused one parameter in enum and text contexts | Explicit casts at each use |
| `P2-004` | Audit helpers were duplicated in four services | One `writeAuditEvent` in `src/services/audit.ts` |

## 3. Design notes

- No schema change was needed for S1-S3; the canonical tables covered ingestion and jobs.
- `src/text.ts` is deliberately neutral (no domain imports) so connectors can normalize and segment without depending on the knowledge core (06 §2).
- The worker runs as a `SERVICE` identity and never reviews or approves.

## 4. Remaining

S4 parser port and sandboxed extraction, S5 passages (segmenter exists; wire into
pipeline), S6 suspicious-content scan, S7 entity resolution stage, S8 candidate
extraction adapter, S9 proposal transaction and validation, S10 website
connector, S11 acceptance corpus. The Phase 2 gate (06 §11) is not yet met.
