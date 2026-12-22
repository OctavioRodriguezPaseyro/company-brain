# Phase 2 status report - 2026-12-22

**Charter:** `phase2-implementation.md` (granted 2026-12-22).
**Plan:** `roadmap/phase-02-ingestion-plan.md`.
**Status: IN PROGRESS.** Slices S1-S11 implemented; remaining gaps are listed in §4.

## 1. Executed and passed

`npx vitest run`: 26 files, 132 tests, all passing against real PostgreSQL 17.
`npm run typecheck`: clean.

| Slice | What landed | Tests |
|---|---|---|
| S1 Ingestion persistence | `src/services/ingestion.ts`: raw-byte hashing (`RAW-v1`), duplicate no-op with `ingest.duplicate` audit, revision numbering, supersession, per-source advisory lock for concurrent ingests, workspace scope via RLS | `ingestion.test.ts` (6) |
| S2 Job catalog and worker | `src/services/jobs.ts` (idempotent enqueue, `FOR UPDATE SKIP LOCKED` claim, backoff, lease reaper, savepoint-isolated handler), `src/worker.ts` + `npm run worker` | `jobs.test.ts` (7) |
| S3 Connector contract | `src/connectors/types.ts` (normative 06 §2), `errors.ts` (safe taxonomy), `manual.ts` (manual/text), conformance kit in `tests/support/`, shared text module `src/text.ts` | `connectors.test.ts` (5) |
| S4 Parser port | `src/ingestion/parsers/`: magic-byte MIME verification, size/page limits before parsing, text adapter, sandboxed `pdftotext` adapter (separate process, timeout, bounded output), explicit `NO_TEXT_LAYER`/`ENCRYPTED` failures | `parsers.test.ts` (8) |
| S5 Canonicalization and passages | `src/text.ts`: NFC/CRLF normalization, extracted-text hash, deterministic versioned passage segmentation, verbatim quote location | `connectors.test.ts`, `ingestion.test.ts` |
| S6 Suspicious-content scan | `src/ingestion/scan.ts`: heuristic signals (instruction override, role impersonation, bidi/zero-width, hidden text, exfiltration links), severity, quarantine recommendation, log redaction; the worker records signals as revision metadata | `scan.test.ts` (5) |
| S7 Entity resolution stage | Migration 009: `canonical_alias()` (NFC, casefold, whitespace collapse), resolve_alias records unresolved occurrences, GLOBAL entities included in workspace scoping, alias hashes backfilled | `entity_resolution.test.ts` (3), `ac09_entities.test.ts` |
| S8 Extraction adapter | `src/ingestion/candidates.ts`: CandidateSchema, provider-agnostic interface, no-provider mode, schema + verbatim quote verification against passages | `proposal_pipeline.test.ts` (6) |
| S9 Proposal transaction | `src/services/proposal-pipeline.ts`: validated candidate -> scan -> one immutable revision -> pg_trgm near-duplicate conflicts; HIGH signals create the proposal as QUARANTINED (never approvable until release) | `proposal_pipeline.test.ts` |
| S10 Website connector | `src/connectors/web.ts`: robots.txt, allowlist, depth/page caps, per-host rate limit, URL canonicalization, redirect dedupe, raw-byte change detection, 404/410 deletion, JS-only pages fail explicitly | `web_connector.test.ts` (7) |
| S11 Acceptance corpus and operations | `acceptance_corpus.test.ts` covers 06 §11 (PDF -> proposal, duplicate pair, malicious document quarantine, scanned PDF failure without blocking retrieval, website snapshot, ambiguous alias); source changes mark evidence `REQUIRES_VERIFICATION` without falsifying knowledge; `process_source` job runs discover -> fetch -> revision -> scan -> extract -> propose; source-health endpoint and refresh; operator runbook | `acceptance_corpus.test.ts` (6), `pipeline.test.ts` (6), `ingestion.test.ts` |

## 2. Defects found and fixed

| ID | Defect | Fix |
|---|---|---|
| `P2-001` | `job_runs` is immutable by trigger, but the worker updated run rows after the fact | One immutable run row per attempt, written when the attempt ends (`SUCCESS`, `FAILURE`, `LEASE_EXPIRED` from the reaper) |
| `P2-002` | Concurrent identical ingests could let the loser supersede the winner's revision | Transaction-scoped advisory lock per source; concurrency test proves one revision |
| `P2-003` | Job and relationship status updates reused one parameter in enum and text contexts | Explicit casts at each use |
| `P2-004` | Audit helpers were duplicated in four services | One `writeAuditEvent` in `src/services/audit.ts` |
| `P2-005` | `jobs.run_after` defaulted to the application clock; with clock skew the job was not claimable | Default to the database clock (`coalesce($6, now())`) |

## 3. Design notes

- No schema change was needed for S1-S3; the canonical tables covered ingestion and jobs.
- `src/text.ts` is deliberately neutral (no domain imports) so connectors can normalize and segment without depending on the knowledge core (06 §2).
- The worker runs as a `SERVICE` identity and never reviews or approves.

## 4. Remaining

The Phase 2 gate (06 §11) is exercised by the acceptance corpus. Recorded
limitations before the phase can be declared complete:

- Near-duplicate conflicts are only recorded for actors with `review` permission
  (RLS on `conflicts`); proposals from plain contributors are not scanned.
- The worker runs in-process handlers; there is no separate queue UI or metrics.
- DOCX/XLSX and OCR are not implemented (owner decision, plan §7).
- The `@fastify/otel` observability and backup/PITR work belong to Phase 8.
