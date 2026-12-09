# Phase 0 — Design validation workspace

**Status:** Phase 0 and Phase 0.1 PASSED. This is not application code and not a production deployment.

## Objective

Prove that the frozen design in `../docs/design/` can actually be represented and enforced by PostgreSQL, using a disposable container and the synthetic company fixture. Design documents are **frozen** for Phase 0; discovered defects are recorded in `reports/findings.md` and corrected in the validation SQL only.

## Scope

- `sql/schema.sql` — declarative DDL extracted from `docs/design/03-POSTGRESQL-SCHEMA.md`, with validation-only corrections.
- `sql/90-validation-setup.sql`, `sql/91-validation-helpers.sql` — least-privilege runtime role and implementations of the design pseudocode needed to exercise contracts.
- `fixtures/company.sql`, `fixtures/constants.json` — deterministic synthetic company.
- `tests/` — executable acceptance gates (being added).
- `reports/` — load logs, findings and the separate Vouch CI consideration.
- `scripts/run.sh` — disposable container orchestration.

## Explicit exclusions

- No application implementation, API layer, MCP server or UI.
- No Vouch runtime dependency, no shared repository or lifecycle, no modification to Vouch.
- No production database, deployment or service.
- No Markdown/projection/Redis/BullMQ/vector infrastructure.

## Relationship to Vouch

Vouch is evaluated only as a possible future **CI change-assurance layer**, in a separate non-blocking document: `reports/vouch-ci-consideration.md`. It is not required for Phase 0 completion, is not a runtime dependency, and does not replace Company Brain's own executable tests.

## Mandatory validation gates

1. Structural: schema applies to real PostgreSQL; RLS enabled on all tenant tables.
2. Isolation: cross-tenant and cross-workspace reads return nothing.
3. Approval: content-hash binding, CAS, concurrent approval, agent self-approval denial.
4. Idempotency: replay and fingerprint conflict.
5. Entity resolution: aliases and unambiguous ambiguity handling.
6. Bitemporal queries.
7. Evidence invalidation without falsifying knowledge.
8. Crypto-shredding mechanics.
9. Job lease expiration and recovery.
10. Audit integrity.
11. Backup and restore.

All gates run against real PostgreSQL, not mocked repositories.
