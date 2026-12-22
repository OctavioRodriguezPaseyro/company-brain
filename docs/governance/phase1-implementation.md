# Phase 1 implementation charter

**Authorization:** Granted by the project owner on 2026-12-09. This is the only authorization in force.
**Baseline:** Phase 0.1 validation commit `bb2e25c32ee659accbc530572480a6f7c074cc80`; report `validation/reports/phase0.1-report.md`.
**Phase:** 1 — Trustworthy knowledge foundation.

## 1. Scope (included)

1. TypeScript/Node application with REST HTTPS-capable Fastify server (local HTTP in dev).
2. `node-pg-migrate` migrations generated from the canonical PostgreSQL artifact.
3. Trusted server-side organization provisioning: one organization per deployment, identity from server configuration and verified credentials, never client input.
4. Initial authentication boundary: opaque bearer tokens, hash-at-rest, expiry, rotation, revocation; actor identity derived only from verified tokens.
5. Basic RBAC matching `04 §11`: OWNER, ADMIN, REVIEWER, CONTRIBUTOR, MEMBER; workspace and personal-scope checks enforced in SQL and application.
6. Entity management: canonical entities, aliases, deterministic resolution, explicit ambiguity records.
7. Knowledge foundation: items, immutable revisions, claims, evidence, relationships, bitemporal fields.
8. Content canonicalization and `CH-CANON-v1` hashing, with reviews bound to exact hash/revision.
9. Lifecycle transitions and CAS approval; reject, quarantine/release paths where reachable by Phase 1 roles.
10. Minimal review queue and human review endpoints (approve/reject/modify/quarantine/release).
11. Lexical search with hard ACL filtering, metadata filters and bitemporal query support.
12. Idempotency for proposal and review operations.
13. Immutable, hash-chained audit events emitted for every state change.
14. Own executable unit and integration tests against real PostgreSQL; Phase 0.1 fixture retained as defense-in-depth baseline.

## 2. Explicit exclusions (not authorized by this charter)

- MCP server, external agents, OAuth, agent budgets and agent credential flows (Phase 4).
- Ingestion connectors, extraction models, document/PDF parsers (Phase 2).
- pgvector, semantic/multilingual embeddings (Phase 7).
- Slack/email/business APIs (Phase 6).
- Autonomous cleanup and AI-assisted maintenance (Phase 7).
- KMS integration, real crypto-shredding execution, PITR/production backups (Phase 5/8).
- Markdown/R2 projections, Redis, BullMQ, external vector DB, graph DB.
- Vouch dependency or CI integration.
- Production deployment.

## 3. Acceptance criteria (Phase 1 gate)

| ID | Criterion | Test |
|---|---|---|
| AC-1 | Migrations apply cleanly to a fresh PostgreSQL database from the canonical schema | migration integration test |
| AC-2 | Unauthenticated requests are rejected; identity is derived from verified token only | auth integration test |
| AC-3 | A contributor can create a proposal with evidence; review queue shows it | API integration test |
| AC-4 | Reviewer sees exact hash/content; approval bound to that hash | API integration test |
| AC-5 | Tampered hash or stale expected revision yields `CONFLICT`/`STALE_REVISION` | API integration test |
| AC-6 | Agent/non-reviewer cannot approve; submitter cannot self-approve under default policy | API integration test |
| AC-7 | Cross-tenant/cross-workspace/personal reads return no data | RLS integration test |
| AC-8 | Idempotency same key/fingerprint replays; different fingerprint conflicts | API integration test |
| AC-9 | Entity alias resolution returns exactly one entity; ambiguity never merges | API integration test |
| AC-10 | Lexical search returns only approved, authorized, current-or-stale results with provenance | API integration test |
| AC-11 | Audit events are append-only and hash-chained | integration test |
| AC-12 | Knowledge retrieval works with no AI provider configured | test with provider disabled |
| AC-13 | All Phase 0.1 gates still pass against the baseline fixture | `scripts/run.sh` rerun |

## 4. Change-control rules

1. The Phase 0.1 baseline artifacts are immutable. Do not edit them to accommodate implementation.
2. Any schema change beyond the baseline MUST be a forward migration with a recorded reason and an acceptance test.
3. Any change to a Phase 0.1 acceptance criterion requires re-running the baseline validation suite.
4. One organization per deployment: organization identity is server configuration; client input cannot select or alter it.
5. RLS remains enabled and forced. Cross-organization tests remain as defense-in-depth/future-compatibility tests, not as proof of multi-tenant deployment support.
6. No capability from the exclusion list may be introduced without a new explicit owner authorization.
7. Every commit must map to a charter item or a recorded defect.

## 5. Known Phase 1 gap to resolve by migration

The canonical schema has no credential table for human `USER` actors. Phase 1 adds `api_tokens` via forward migration `002_api_tokens` and records this as a concrete defect fix; the baseline schema is not edited.

## 6. Completion

Phase 1 is complete only when all AC-1…AC-13 pass on real PostgreSQL and the owner receives a report distinguishing specified, implemented, executed and passed tests. No further phase is authorized by this charter.
