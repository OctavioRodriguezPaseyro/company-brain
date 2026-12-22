# Roadmap plans (Phases 2-10)

**Status: planning only.** The Phase 1 charter authorizes no later phase
(`../phase1-implementation.md §2, §6`). Each plan below requires its own owner
authorization before any code is written.

These are evidence-based plans: every phase is mapped to the design documents
(`docs/design/`) and to external sources (specs, project docs, benchmarks) with
URLs. Numbers from secondary or vendor sources are marked *unverified*; the
implementation phase must reproduce any number it relies on.

Size labels (S/M/L) are relative planning estimates defined per document, not
commitments; the Phase 1 experience is that test infrastructure and RLS details
take longer than the happy-path code.

| Phase | Plan | Focus | Depends on |
|---|---|---|---|
| 2 | [phase-02-ingestion-plan.md](phase-02-ingestion-plan.md) | Connectors, parsing, extraction into proposals | Phase 1 |
| 4 | [phase-04-05-plan.md](phase-04-05-plan.md) | MCP server, agents, OAuth, credentials, budgets | Phase 1-2 |
| 5 | same document | Erasure execution, KMS crypto-shredding (legal gate) | Phase 4; `OQ-007` legal review |
| 6 | [phase-06-07-plan.md](phase-06-07-plan.md) | Slack/email/business API actions | Phase 4 |
| 7 | same document | pgvector, multilingual embeddings, AI-assisted maintenance | Phase 2, 4 |
| 8 | [phase-08-10-plan.md](phase-08-10-plan.md) | Production hardening: observability, PITR, restore drills | before any deployment |
| 10 | same document | Product UX for reviewers, contributors, admins | Phase 1 API |

## Recommended sequence

```
Phase 1 (done) -> Phase 2 ingestion -> Phase 10 UX (reviewer MVP) -> Phase 4 MCP
               -> Phase 7 semantic search -> Phase 6 integrations
Phase 5 erasure: after Phase 4, gated on legal review (OQ-007)
Phase 8 hardening: before any deployment, re-run before each release
```

Rationale: ingestion (2) makes the brain useful; a reviewer surface (10) makes
review trustworthy; MCP (4) opens it to agents; semantic search (7) improves
retrieval; Slack/email (6) drives adoption. Hardening (8) is a gate, not a
feature phase.

## Ground rules for every phase

- Reuse the Phase 1 pattern: charter -> forward migrations with recorded reason
  and acceptance test -> integration tests against real PostgreSQL -> a report
  separating specified / implemented / executed / passed.
- No exclusion-list capability without a new owner authorization.
- PostgreSQL remains the only runtime datastore (`OPS-017`); no Redis, vector DB
  or graph DB in the MVP.
- Retrieved and imported content is data, never instructions.
- Core retrieval must keep working with no AI provider configured (`OPS-015`).
