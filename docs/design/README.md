# Company Brain — design package index

**Document type:** Design specification. Nothing here is executable.
**Completion status:** See [`15-OPEN-QUESTIONS-AND-RISKS.md`](15-OPEN-QUESTIONS-AND-RISKS.md#completion-status).
**Version:** 1.0 — consolidated design pass.

---

## 1. Purpose

This package specifies a company-wide knowledge infrastructure completely enough that an implementation agent does not need to make fundamental architectural decisions. It defines contracts, states, authorization rules, failure modes and acceptance criteria for every important behavior.

`03-POSTGRESQL-SCHEMA.md` contains declarative DDL as a **design artifact**. It is not a migration and has not been executed against any database.

## 2. Environment inspection record (required by the mission)

Inspected before design:

- Working directory: `/home/octavio/projects/vouch` — an established TypeScript repository (`vouch-gate` v0.13.0) implementing proof-carrying pull requests for agent-written code. It has its own schemas, ADRs, RFCs, governance documents, release process and test suite. It is a **separate product** and was left unmodified.
- `/home/octavio/projects/company-brain` did not exist. It was created as a documentation-only directory for this design package.
- Available tooling observed in the inspected repository: Node.js 22+, TypeScript, Vitest, Prettier, AJV, YAML, JSON Schema under `schema/`. These are conventions of the *other* repository; they are evidence of the owner's toolchain preference, not inherited infrastructure.
- No Company Brain code, database, schema, deployment configuration or infrastructure exists.

**Recorded assumptions** (unverifiable from the repository; listed as owner decisions in `15-OPEN-QUESTIONS-AND-RISKS.md`):

- A1 — PostgreSQL is available as a managed or self-hosted service chosen by the owner.
- A2 — Object storage is available but is **not required by the MVP**.
- A3 — AI provider access is optional; the canonical repository must work with none.
- A4 — Deployment model (single tenant per deployment vs. multi-tenant SaaS) is an owner decision; the design supports both but recommends one deployment per organization for the MVP.
- A5 — The organization has at least two humans able to act as reviewers; this is required for separation of duties.
- A6 — No jurisdiction-specific legal advice has been obtained; erasure design is engineering-level only.

## 3. Reading order and dependencies

```
00-EXECUTIVE-DESIGN.md
        │
        ▼
01-REQUIREMENTS-AND-INVARIANTS.md
        │
        ▼
02-DOMAIN-MODEL.md ──────────────► 03-POSTGRESQL-SCHEMA.md
        │                                    │
        ├──────────────► 04-LIFECYCLE-AND-RBAC.md
        │                                    │
        └──────────────► 05-SECURITY-AND-PRIVACY.md
                                              │
        06-INGESTION-AND-PROVENANCE.md ◄──────┤
        07-SEARCH-AND-RETRIEVAL.md ◄──────────┤
        08-MCP-AND-API-CONTRACTS.md ◄─────────┤
        09-JOBS-AND-MAINTENANCE.md ◄──────────┤
        10-PRODUCT-UX-AND-WORKFLOWS.md ◄──────┘
                    │
                    ▼
        11-INFRASTRUCTURE-AND-OPERATIONS.md
                    │
                    ▼
        12-ACCEPTANCE-AND-TEST-PLAN.md ──► 14-REQUIREMENTS-TRACEABILITY.md
                    │
                    ▼
        13-ARCHITECTURAL-DECISIONS.md
                    │
                    ▼
        15-OPEN-QUESTIONS-AND-RISKS.md
```

Documents 00–05 are normative for everything after them. If a later document conflicts with an earlier one, the earlier document wins and the conflict is a defect.

## 4. ID namespaces and conventions

| Prefix | Meaning | Example |
|---|---|---|
| `R-xxx` | Requirement | `R-SEC-014` |
| `INV-n` | Architectural invariant | `INV-3` |
| `T-xxx` | Test case | `T-042` |
| `S-nn` | Synthetic fixture scenario | `S-07` |
| `ADR-nnn` | Architecture decision record | `ADR-012` |
| `OQ-nnn` | Open question requiring owner decision | `OQ-004` |
| `RSK-nnn` | Risk | `RSK-011` |
| `DEF-nnn` | Design defect found in review | `DEF-003` |
| `FR-nnn` / `INT-nnn` / `SEC-nnn` / `OPS-nnn` / `UX-nnn` / `NFR-nnn` | Requirement categories used inside document 01 | `FR-018` |

Conventions:

- Table names: `snake_case`, plural.
- Column names: `snake_case`.
- Enums and status values: `UPPER_SNAKE_CASE`.
- API and MCP fields: `camelCase`.
- All identifiers are UUIDv7 (`uuid` column type) except `audit_events.seq` (`bigint`), which is monotonic.
- All timestamps are UTC `timestamptz`; stored values are always UTC.
- All hashes are SHA-256 unless explicitly stated otherwise.
- Normative language: **MUST**, **MUST NOT**, **SHOULD**, **MAY** as defined in RFC 2119.
- Mermaid diagrams are schematic; they do not replace the transition and contract tables.

## 5. Core vocabulary (used identically in every document)

| Term | Definition |
|---|---|
| **Organization** | Tenant boundary. Every canonical record carries `organization_id`. |
| **Workspace** | Scope within an organization: `GLOBAL`, `PROJECT` or `PERSONAL`. |
| **Source** | An external or manual origin of information, with durable identity. |
| **Source revision** | Immutable snapshot of source content at a point in time, content-addressed. |
| **Entity** | Canonical real-world subject or object (person, product, team, policy, system, segment, project, concept). Distinct from a knowledge item. |
| **Alias** | A name by which an entity is known; resolves to exactly one canonical entity. |
| **Knowledge item** | Stable identity of a piece of company knowledge. |
| **Knowledge revision** | Immutable content snapshot of a knowledge item. |
| **Claim** | Structured subject–predicate–object assertion attached to a revision. |
| **Evidence** | A located passage in a specific source revision supporting a revision or claim. |
| **Relationship** | Typed, reviewable edge between knowledge items and/or entities. |
| **Review** | An attributable decision bound to an exact `(revision_id, content_hash)` pair. |
| **Authority** | Provenance-derived trust level of the source; independent of confidence and verification. |
| **Confidence** | Extraction-quality metadata; never a probability that a claim is true. |
| **Verification** | The result of an applicable verification policy run against a revision/evidence set. |
| **Valid time** | When a statement was true in the real world (`valid_from`, `valid_until`). |
| **Transaction time** | When the system recorded or superseded a revision (`recorded_at`, `superseded_at`). |
| **Approval** | A `review` with decision `APPROVE` that is currently applicable to a revision. |
| **Projection** | Any derived representation (future Markdown export, snapshot); never a source of truth. |

## 6. Document inventory

| File | Purpose |
|---|---|
| `00-EXECUTIVE-DESIGN.md` | Scope, boundaries, principles, architecture summary, major decisions |
| `01-REQUIREMENTS-AND-INVARIANTS.md` | Numbered, traceable requirements and invariants |
| `02-DOMAIN-MODEL.md` | Canonical domain, entity resolution, claims, revisions, bitemporality, ER diagram |
| `03-POSTGRESQL-SCHEMA.md` | Normative schema, RLS, triggers, helper functions, indexes |
| `04-LIFECYCLE-AND-RBAC.md` | Six state machines, transition tables, approval/concurrency rules, RBAC matrix |
| `05-SECURITY-AND-PRIVACY.md` | Threat model, isolation, auth, erasure, audit, adversarial ledger |
| `06-INGESTION-AND-PROVENANCE.md` | Connector contract, pipeline, evidence, untrusted input |
| `07-SEARCH-AND-RETRIEVAL.md` | Hybrid retrieval, ranking, multilingual, vector isolation |
| `08-MCP-AND-API-CONTRACTS.md` | REST + MCP tool contracts, errors, idempotency, budgets |
| `09-JOBS-AND-MAINTENANCE.md` | Job queue, leases, recovery, verification policies, kill switch |
| `10-PRODUCT-UX-AND-WORKFLOWS.md` | Screens, journeys, review UI, notifications, conflicts |
| `11-INFRASTRUCTURE-AND-OPERATIONS.md` | Stack, migrations, backup/PITR/restore, monitoring, cost |
| `12-ACCEPTANCE-AND-TEST-PLAN.md` | Test strategy, matrix, synthetic fixture scenarios |
| `13-ARCHITECTURAL-DECISIONS.md` | ADRs, alternatives, consequences |
| `14-REQUIREMENTS-TRACEABILITY.md` | Requirement → artifact → test mapping |
| `15-OPEN-QUESTIONS-AND-RISKS.md` | Assumptions, owner decisions, risks, review defect ledger, status |
