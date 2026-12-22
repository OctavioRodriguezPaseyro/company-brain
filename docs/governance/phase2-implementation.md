# Phase 2 implementation charter

**Authorization:** Granted by the project owner on 2026-12-22 ("now work on it. one phase at a time"). This is the only authorization in force for Phase 2.
**Baseline:** Phase 1 completion commit `bd52bb3`; report `docs/governance/phase1-report-2026-12-22.md`.
**Plan:** `docs/governance/roadmap/phase-02-ingestion-plan.md` (adopted as the phase scope).
**Phase:** 2 -- Ingestion.

## 1. Scope (included)

The Phase 2 plan's slices S1-S11, in dependency order:

1. Ingestion persistence and source-revision service (hash-based revision detection, supersession).
2. PostgreSQL job catalog and worker skeleton (no Redis/BullMQ).
3. Connector contract, conformance kit and manual/text connector.
4. Parser port and sandboxed document extraction (limits before parsing; text-layer PDF and text).
5. Canonicalization, passages and extracted-text hash.
6. Suspicious-content scan and quarantine routing.
7. Entity resolution stage.
8. Candidate extraction adapter and evidence attachment.
9. Proposal transaction, validation and duplicate scan.
10. Website connector and crawler.
11. End-to-end acceptance corpus and operations.

## 2. Explicit exclusions

The Phase 2 plan §7 exclusions apply in full: business/Slack/email connectors,
OAuth, per-document source-ACL mirroring, embeddings/semantic search, autonomous
approval or rewrite, DOCX/XLSX and OCR unless separately authorized, object
storage, projections, KMS/erasure execution, production deployment.

## 3. Acceptance criteria (Phase 2 gate)

The gate is `docs/design/06-INGESTION-AND-PROVENANCE.md §11`:

- AC-2.1 Re-importing identical bytes produces no new revision and no duplicate item (`T-084`).
- AC-2.2 Every extracted fact has located evidence with a verbatim quote (`T-027`).
- AC-2.3 Ambiguous aliases never become claim subjects (`T-019`).
- AC-2.4 Source change marks evidence `REQUIRES_VERIFICATION` and does not falsify knowledge (`T-043`, `T-044`).
- AC-2.5 Malicious documents cannot authorize actions (`T-228`).
- AC-2.6 Model timeout leaves canonical state unchanged (`T-313`).
- AC-2.7 Extraction failures do not block retrieval of existing knowledge (`T-319`).
- AC-2.8 Every slice's own acceptance criteria from the plan are executed and pass.

## 4. Change-control rules

1. The Phase 0/1 baseline artifacts are immutable. Schema changes go in new forward migrations with a recorded reason and an acceptance test.
2. Connectors never import domain modules and never touch the database (design 06 §2).
3. Imported content is data, never instructions.
4. No capability from the Phase 1 charter exclusion list may be introduced without a new owner authorization.
5. Every commit maps to a plan slice or a recorded defect.
6. Core retrieval must keep working with no AI provider configured.

## 5. Completion

Phase 2 is complete only when the plan's exit gate is met and the owner receives
a report distinguishing specified, implemented, executed and passed tests.
