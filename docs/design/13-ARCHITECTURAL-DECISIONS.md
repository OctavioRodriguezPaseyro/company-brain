# 13 — Architectural decision records

Each ADR: context, decision, alternatives, consequences, status. Superseding an ADR requires a new ADR, not an edit.

---

## ADR-001 — PostgreSQL is the canonical repository

**Context:** Markdown files, a vector index and a graph service were considered as co-equal stores.
**Decision:** PostgreSQL is the sole source of truth. All else is reconstructible derived state.
**Alternatives:** Markdown-first (dual source of truth, drift); D1/SQLite (weak constraints/RLS); separate graph and vector stores (provenance split).
**Consequences:** Relational complexity stays in one DB; schema design becomes the critical path; FTS adequate until Phase 7.
**Status:** Accepted.

## ADR-002 — Stable knowledge identity and immutable revisions

**Context:** `updated_at` on a single row plus `supersedes_id` conflated mutation and versioning.
**Decision:** `knowledge_items` is stable identity; `knowledge_revisions` holds immutable content; `current_revision_id` points to the approved revision only.
**Alternatives:** In-place mutation with a history table (approval cannot bind to current bytes); event sourcing only (too heavy for MVP).
**Consequences:** Every edit creates a revision; queries use `current_revision_id` or bitemporal views; storage growth is linear.
**Status:** Accepted.

## ADR-003 — Approval bound to exact content and revision

**Context:** A reviewer could edit a proposal then approve what they originally saw; approval survived content changes.
**Decision:** Reviews store `(target_type, target_id, revision_id, content_hash, algorithm, canonicalization version)`. Applicability requires exact match. `MODIFY` cancels the old task; a new hash requires a new approval.
**Alternatives:** Approve by item ID only (unsafe); trust UI state (unsafe); auto-rehash on change (destroys meaning of review).
**Consequences:** Canonicalization changes require re-review; CAS needed on approval; strong audit story.
**Status:** Accepted.

## ADR-004 — First-class entities and alias resolution

**Context:** Relationships pointing at free-text concepts could not support contradiction detection or merges.
**Decision:** `entities`, `entity_aliases`, `entity_resolution_candidates`, `entity_merges`, `entity_splits` are first-class. Ambiguity is explicit and never silently resolved.
**Alternatives:** Text similarity only (correlated errors, no historical identity); graph DB nodes (separate provenance).
**Consequences:** More schema; extraction must resolve aliases; historical revisions keep original entity IDs and resolve through merge chains.
**Status:** Accepted.

## ADR-005 — Structured claims with typed objects and qualifiers

**Context:** "Facts" as arbitrary paragraphs cannot be deterministically compared.
**Decision:** Claims use subject entity, controlled predicate, typed object and qualifiers; rules detect contradictions; models only propose.
**Alternatives:** Paragraph-only facts (no deterministic contradiction); fully open RDF/OWL (too heavy).
**Consequences:** Predicate vocabulary needs migration-governed extension; `UNCLASSIFIED` claims cannot drive contradiction.
**Status:** Accepted.

## ADR-006 — Bitemporal history

**Context:** "What did we believe then?" and "What was actually true then?" are different questions.
**Decision:** Valid time on revisions/claims; transaction time via `recorded_at`/`superseded_at`; corrections are new revisions linked by `SUPERSEDES`.
**Alternatives:** Single timestamp (cannot answer either question reliably); full bitemporal extension (overkill).
**Consequences:** Queries must state which time axis they use; UI must expose both.
**Status:** Accepted.

## ADR-007 — RLS with per-transaction `SET LOCAL`

**Context:** Application RBAC alone is fragile; RLS alone can be bypassed by privileged roles or pool leakage.
**Decision:** Enable and force RLS on all tenant tables; set identity via `SET LOCAL` in every transaction; runtime role is not owner and has no `BYPASSRLS`; permissions derived from DB state.
**Alternatives:** Trust app layer only; trust RLS only; use `SET` session context (pool leak).
**Consequences:** Every transaction must be wrapped correctly; tests require real PostgreSQL; admin access uses audited views.
**Status:** Accepted.

## ADR-008 — Hard ACL filtering before vector retrieval

**Context:** Approximate indexes can leak candidates, scores and counts.
**Decision:** Build an allowed-revision set first; exact scan over allowed set for the first vector release; per-tenant partial indexes only after tests justify them.
**Alternatives:** Global HNSW with post-filter (rejected); single HNSW with unverified filter semantics (not trusted).
**Consequences:** Higher compute at scale; strong isolation proof; no count/score side channel.
**Status:** Accepted (Phase 7).

## ADR-009 — Proposals and human approval; no agent approval capability

**Context:** Agent writeback could otherwise change approved knowledge directly.
**Decision:** Agents get read and proposal tools only; all writes enter `PROPOSED`; human approval is a separate REST capability; no approval tool exists in MCP.
**Alternatives:** Trust model instructions (not a security boundary); agent auto-approval (unauditable).
**Consequences:** Slower writes; clear attribution; human bottleneck is intentional in MVP.
**Status:** Accepted.

## ADR-010 — Signed scoped tokens in MVP, OAuth later

**Context:** Full OAuth 2.0 adds significant surface; the MVP needs strong identity and revocation.
**Decision:** Opaque high-entropy tokens hashed in DB with explicit scopes, expiry and rotation; OAuth 2.0 designed but deferred.
**Alternatives:** OAuth in MVP (larger surface, slower); shared API key (no per-agent attribution).
**Consequences:** Per-agent identity preserved; later OAuth maps to the same actor/scope model.
**Status:** Accepted; owner may authorize OAuth earlier (`OQ-004`).

## ADR-011 — PostgreSQL job queue with `FOR UPDATE SKIP LOCKED`

**Context:** A queue service would add infrastructure before it is needed.
**Decision:** `jobs`/`job_runs` tables, leases, reaper, retries, dead-letter, idempotency.
**Alternatives:** Redis/BullMQ (operational cost); in-process timers (no recovery).
**Consequences:** Polling latency; DB load from queue queries; strong transactional semantics.
**Status:** Accepted.

## ADR-012 — Crypto-shredding and tombstoned authorship

**Context:** Immutable revisions and audit history conflict with erasure and employee departure.
**Decision:** Per-user keys for personal content; destroy key on approved erasure; company knowledge uses organization key; authorship becomes tombstone; audit stores no plaintext.
**Alternatives:** Row deletion (violates immutability); in-place redaction (corrupts hashes); legal hold alone (fails legitimate erasure).
**Consequences:** KMS deletion policy is critical; restores cannot resurrect erased personal data; legal validity needs owner/legal review.
**Status:** Accepted engineering decision; legal validity open (`OQ-007`).

## ADR-013 — pgvector deferred to Phase 7

**Context:** Lexical, entity and graph retrieval cover the MVP; embeddings add cost and isolation risk.
**Decision:** No embeddings or vector index in MVP; schema reserves a clearly marked Phase 7 table.
**Alternatives:** Semantic search from day one (premature infrastructure).
**Consequences:** Conceptual queries are weaker initially; no AI-provider dependency for retrieval.
**Status:** Accepted.

## ADR-014 — Separate state machines per concern

**Context:** One status field could not express proposal, knowledge, evidence, verification, review and source states simultaneously.
**Decision:** Six independent machines with defined interaction hooks.
**Alternatives:** One overloaded enum (loses information); workflow engine (premature).
**Consequences:** More transitions to test; each state has defined exit; no orphan states.
**Status:** Accepted.

## ADR-015 — No Markdown/R2 projections in MVP

**Context:** The valuable artifact is canonical knowledge; Markdown is a projection with no current consumer.
**Decision:** Exclude projections entirely from MVP; outbox exists only for notifications. Future projections use transactional outbox and are never authoritative.
**Alternatives:** Sync Markdown from day one (dual source of truth, retry complexity).
**Consequences:** No human-readable file export initially; simpler consistency model.
**Status:** Accepted.

## ADR-016 — TypeScript as implementation language

**Context:** The inspected owner repository uses TypeScript/Node 22+.
**Decision:** TypeScript with strict type checking; JSON Schema for external contracts.
**Alternatives:** Plain JavaScript (weaker invariants); Python (different toolchain).
**Consequences:** Build step; dependency on Node 22+.
**Status:** Accepted.

## ADR-017 — Migration tool: node-pg-migrate

**Context:** The inspected repository has no migration tool or ORM.
**Decision:** SQL-first migrations with checksums via `node-pg-migrate`, expand-and-contract, reviewed rollback.
**Alternatives:** ORM migrations (hide RLS/triggers); hand-rolled runner (error-prone).
**Consequences:** Explicit SQL must be reviewed carefully; owner confirmation pending.
**Status:** Proposed — `OQ-014`.

## ADR-018 — One organization per deployment recommended

**Context:** Multi-tenant SaaS raises isolation, cost attribution and restore complexity.
**Decision:** Recommend one deployment/cluster per organization for MVP; schema supports multi-tenant but requires additional approval.
**Alternatives:** Multi-tenant from day one (higher risk).
**Consequences:** More deployments at scale; simpler isolation and compliance.
**Status:** Accepted recommendation — `OQ-002`.

## ADR-019 — Bounded graph traversal

**Context:** Recursive relationship queries can be expensive and can leak private endpoints.
**Decision:** Default depth 3, hard cap 5, cycle suppression, visibility check at every hop.
**Alternatives:** Unlimited traversal (DoS and leakage risk); no traversal (loses context).
**Consequences:** Some deep context missed; `truncated` flag returned.
**Status:** Accepted.

## ADR-020 — Confidence has a capped, narrow role

**Context:** Model self-reported confidence is often mistaken for truth probability.
**Decision:** Stored as extraction quality; max 0.05 of ranking; review-priority input; labelled `extractionQuality`; cannot auto-approve.
**Alternatives:** Drop confidence entirely (loses useful triage); use as truth score (unsafe).
**Consequences:** Requires calibration documentation; users must see the label.
**Status:** Accepted.

## ADR-021 — Budgets and kill switch in the first agent release

**Context:** Deferring cost controls to maintenance allows unbounded spend immediately.
**Decision:** Request/token/cost limits, loop detection, circuit breaker and kill switch ship with MCP in Phase 4.
**Alternatives:** Defer to Phase 7 (rejected).
**Consequences:** Some legitimate long sessions are throttled; configurable by owner (`OQ-012`).
**Status:** Accepted.

## ADR-022 — Review tasks separate from immutable reviews

**Context:** Assignment, priority, due dates and cancellation are mutable; review decisions are immutable.
**Decision:** `review_tasks` holds workflow state; `reviews` holds the decision bound to hash.
**Alternatives:** One table (either mutable approvals or unassignable queue).
**Consequences:** Two tables per review workflow; task cancellation on content change.
**Status:** Accepted.

## ADR-023 — Human self-approval prohibited by default

**Context:** Small teams may be tempted to let the submitter approve.
**Decision:** Default denies self-approval for humans and always denies it for agents. Exception requires `OWNER` policy and is recorded as `OQ-005`.
**Alternatives:** Allow self-approval (weak separation of duties).
**Consequences:** Small organizations need at least two reviewers; setup gate enforces this.
**Status:** Accepted default.

## ADR-024 — No silent entity merge or knowledge promotion

**Context:** Ambiguity and private knowledge can be accidentally absorbed into shared truth.
**Decision:** Explicit candidate records, review-bound merges, owner-only sharing initiation and non-owner approval.
**Alternatives:** Heuristic auto-merge (irreversible corruption risk).
**Consequences:** More manual curation; historical integrity preserved.
**Status:** Accepted.
