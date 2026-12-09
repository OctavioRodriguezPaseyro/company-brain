# 00 — Executive design

## 1. Product objective

Company Brain is company-owned knowledge infrastructure. It collects information from systems humans already use, converts it into structured, traceable knowledge, preserves what it came from, verifies it under explicit policies, and makes it available to humans and AI agents through permission-aware interfaces.

The product must remain useful when every AI provider is unavailable. AI is an optional producer and consumer of knowledge, never the repository itself.

### 1.1 Scope of the MVP (Phase 1–4)

Included:

- Organizations, workspaces (`GLOBAL`, `PROJECT`, `PERSONAL`), users and roles.
- Canonical entities with aliases, resolution and ambiguity handling.
- Knowledge items, immutable revisions, structured claims, evidence, relationships.
- Content-bound approvals, explicit lifecycle state machines, minimal review queue.
- RLS-based tenant/workspace isolation and server-side RBAC.
- Website, PDF and plain-text ingestion with source revisions and provenance.
- PostgreSQL full-text search, trigram fallback, entity-aware and temporal retrieval.
- REST API and MCP Streamable HTTP server with read and proposal tools.
- Signed scoped API tokens, agent identity, idempotency, rate limits and cost caps.
- In-app notifications, audit history, conflict reporting, erasure workflow.
- PostgreSQL-backed job queue with leases, retries and dead-letter handling.
- Notification outbox (transactional outbox used only for in-app notifications, not projections).

Explicitly excluded from the MVP:

- Slack, email, meeting transcripts and generic business-system connectors (Phase 6).
- pgvector, embeddings and semantic/approximate retrieval (Phase 7).
- Autonomous cleanup, AI consolidation and relationship discovery (Phase 7).
- Markdown exports, R2 projections, outbox-based projection sync (only when a real consumer exists).
- Complex enterprise workflow engines.
- OAuth 2.0 (staged after MVP; signed scoped tokens in MVP).
- Personal-brain and infrastructure products.

### 1.2 Boundary relative to Vouch

Company Brain and Vouch are separate products, repositories and lifecycles. They do not share naming, deployment, databases or trust models. No Vouch code or internal implementation is assumed.

Two engineering principles are incorporated from Vouch's public design:

1. **Approvals are cryptographically bound to exact content and revision** — see `04-LIFECYCLE-AND-RBAC.md §5` and `05-SECURITY-AND-PRIVACY.md §6`.
2. **Claims, policies, evidence and decisions carry explicit provenance and reproducible verification** — see `02-DOMAIN-MODEL.md` and `06-INGESTION-AND-PROVENANCE.md`.

This is conceptual reuse only; there is no runtime or code dependency.

## 2. Operating principles (normative)

| ID | Principle | Consequence |
|---|---|---|
| `INV-1` | PostgreSQL is canonical | All other representations are rebuildable projections. |
| `INV-2` | Revisions are immutable | No `UPDATE` of approved content; new revision + new review. |
| `INV-3` | Authorization is server-side | Prompts, retrieved text and model output never grant permission. |
| `INV-4` | Provenance is mandatory | No approved fact without a source revision and located evidence, except explicitly human-declared knowledge with `MANUAL` provenance. |
| `INV-5` | AI output is untrusted | Proposals only; human approval required; agents cannot self-approve. |
| `INV-6` | Fail closed and stay recoverable | Crashes, retries, partial uploads and provider outages cannot corrupt canonical state. |
| `INV-7` | Hard filters before ranking | Permission filtering precedes retrieval, ranking and caching at every layer. |
| `INV-8` | Explicit over implicit | No silent promotion, merge, supersession, deletion or entity resolution. |
| `INV-9` | Deterministic before probabilistic | SQL/rules do what SQL/rules can; models propose, never enforce. |
| `INV-10` | Every action is attributable | Every state change emits an immutable, hash-chained audit event. |

These are mandatory. Any design or implementation that violates one is non-conformant regardless of how well it works.

## 3. Architecture summary

```mermaid
flowchart TB
    subgraph Sources["Sources"]
        MANUAL["Manual entry"]
        WEB["Websites"]
        DOC["PDF / text"]
        APP["Business apps & APIs (Phase 6)"]
    end

    subgraph Edge["Untrusted input boundary"]
        CONN["Connector interface"]
        NORM["Normalize + hash + revision detect"]
        SCAN["Injection scan (signal only)"]
        EXTRACT["Extraction adapter (optional AI)"]
    end

    subgraph Core["Canonical core — PostgreSQL"]
        REPO["Organizations / workspaces / users / agents"]
        ENT["Entities + aliases + resolution"]
        KB["Knowledge items + immutable revisions + claims"]
        EVID["Source revisions + evidence"]
        GOV["Relationships / reviews / verification / policies"]
        AUDIT["Audit events + idempotency keys + jobs"]
    end

    subgraph Interface["Controlled interfaces"]
        API["REST API"]
        MCP["MCP server (Streamable HTTP)"]
        UI["Human management UI"]
    end

    subgraph Derived["Derived, never authoritative"]
        SEARCHIDX["Search index / lexical tsvectors"]
        FUTURE["Optional embeddings / projections"]
    end

    Sources --> Edge --> Core
    Core <--> Interface
    Core --> Derived
    Derived -.->|"rebuildable from canonical"| Core
```

### 3.1 Component responsibilities

| Component | Owns | Must not own |
|---|---|---|
| Connector | Fetch, authenticate, discover, normalize source material | Knowledge semantics, approval, database writes |
| Ingestion pipeline | Raw preservation, hashing, revision detection, candidate extraction, evidence linkage | Authorization decisions, final knowledge state |
| Canonical repository | All truthful state, revisions, permissions, audit | Model calls, business logic outside constraints |
| Governance services | Lifecycle transitions, reviews, verification, policies | Direct table writes bypassing helper functions |
| Retrieval service | ACL filtering, ranking, evidence assembly | Mutating knowledge |
| MCP server | Tool contracts, agent identity, budgets, error semantics | Approval capability, unrestricted DB access |
| Human UI | Review, curation, administration | Bypassing transitions or role checks |
| Job runner | Claiming, leases, retries, idempotency | Silent destructive changes |

## 4. Key design decisions

Summarized here; full context, alternatives and consequences are in `13-ARCHITECTURAL-DECISIONS.md`.

| ADR | Decision | Principal reason |
|---|---|---|
| `ADR-001` | PostgreSQL canonical; Markdown/object storage excluded from MVP | Single source of truth; no dual-write problem |
| `ADR-002` | Stable `knowledge_item` + immutable `knowledge_revision` | Approval binding and historical integrity |
| `ADR-003` | Review bound to `(revision_id, content_hash, canon_version)` | Modified proposals cannot inherit approval |
| `ADR-004` | First-class entities, aliases and resolution queue | Contradiction detection needs canonical subjects |
| `ADR-005` | Structured claims with typed objects and qualifiers | Deterministic contradiction detection is possible |
| `ADR-006` | Bitemporal queries (valid time + transaction time) | Historical questions need both axes |
| `ADR-007` | RLS with per-transaction `SET LOCAL` context | Defense in depth beneath application RBAC |
| `ADR-008` | Hard ACL filter before vector/ANN retrieval | Approximate indexes can leak candidates |
| `ADR-009` | Agent proposals + human approval; no agent approval tool | Separation of duties |
| `ADR-010` | Signed scoped API tokens in MVP; OAuth later | Smaller, safer initial surface |
| `ADR-011` | PostgreSQL job table + `FOR UPDATE SKIP LOCKED` | No premature Redis/BullMQ |
| `ADR-012` | Crypto-shredding for personal data; tombstoned authorship | Reconciles immutability with erasure |
| `ADR-013` | pgvector deferred to Phase 7 | Lexical + entity retrieval suffices initially |
| `ADR-014` | Separate state machines per concern | One overloaded status cannot express all invariants |

## 5. Major improvements over the source concept

1. **Entities and claims are first-class**, not implied by paragraphs and free-text relationships.
2. **Revision identity is unambiguous** — item identity and immutable revisions are separate tables; `current_revision_id` is the only pointer to approved content.
3. **Approval is bound to exact bytes** with a versioned canonicalization rule; a reviewer who edits gets a different hash and must re-review.
4. **No orphan states** — `QUARANTINED`, `REJECTED`, `STALE`, `AMBIGUOUS` all have defined exits and actors.
5. **Governance exists before agent writes** — the review path is in Phase 1; MCP write tools are Phase 4.
6. **Concurrency is designed** — compare-and-swap on `expected_revision_id`, idempotency keys, lease-based jobs.
7. **Erasure is reconciled** with immutable audit through per-user key destruction and metadata minimization.
8. **Budget and kill switch ship with agents**, not with maintenance.
9. **Vector security is specified** rather than assumed.
10. **Backup/restore and migration safety are first-class requirements**, not afterthoughts.

## 6. Success model

The product is working when the synthetic company in `12-ACCEPTANCE-AND-TEST-PLAN.md §5` produces the expected outcomes for all 19 scenarios, and when every requirement in `01-REQUIREMENTS-AND-INVARIANTS.md` maps to a design artifact and an executed test. Documentation alone does not constitute success.

## 7. Completion gate for this phase

- [ ] All invariants `INV-1`…`INV-10` are represented in schema and rules.
- [ ] Every requirement has an ID, a design mapping and a test mapping.
- [ ] No deferred capability is required by an earlier phase.
- [ ] All owner decisions are visible in `15-OPEN-QUESTIONS-AND-RISKS.md`.
