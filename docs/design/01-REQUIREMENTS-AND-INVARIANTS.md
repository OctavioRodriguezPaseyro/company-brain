# 01 — Requirements and invariants

## 1. Conventions

Each requirement has: a stable ID, a category, a normative statement, a phase (`P1`…`P8` per `00-EXECUTIVE-DESIGN.md`), a design reference and a test reference. `M` in the phase column means mandatory in the MVP (P1–P4). Full expansion of design/test references is in `14-REQUIREMENTS-TRACEABILITY.md`.

Every **MUST** in this document is a conformance requirement. Where a numeric target is proposed, it is a **design target**, not a guarantee, and is linked to an owner decision.

## 2. Invariants

| ID | Invariant | Primary enforcement | Test |
|---|---|---|---|
| `INV-1` | PostgreSQL is the sole canonical source of truth | Schema + service boundaries | 03 §1; 11 §4 | T-001, T-002 
| `INV-2` | Approved content is never mutated in place; revisions are immutable | DB triggers + helper functions | 03 §8, §12 | T-010, T-011 
| `INV-3` | Authorization enforced server-side, never by prompt or model output | RLS + RBAC guards | 03 §11, §13; 05 §3 | T-200, T-201 
| `INV-4` | No approved factual record without traceable evidence (manual declarations excepted) | Approval guard `require_evidence` | 04 §8, §9.1 | T-020 
| `INV-5` | AI output is untrusted; agents cannot approve their own proposals | RBAC + review guard | 04 §11, §13 | T-205 
| `INV-6` | Fail closed; retries, crashes and outages cannot corrupt canonical state | Transactions, idempotency, leases | 04 §9.2, §14; 09 §2.3 | T-073, T-301, T-103, T-104 
| `INV-7` | Hard ACL filtering precedes ranking, retrieval and caching | Retrieval pipeline order | 07 §2, §7, §10 | T-500 
| `INV-8` | No silent promotion, merge, supersession, deletion or entity resolution | State machine guards + reviews | 02 §5.6, §5.7; 04 §8 | T-030, T-031, T-032 
| `INV-9` | Deterministic rules run before any model-based operation | Job ordering + policy | 09 §1, §6 | T-306 
| `INV-10` | Every state change emits attributable, hash-chained audit | Audit trigger + chain | 03 §12, §13; 05 §7 | T-075, T-221 

## 3. Functional requirements

| ID | Requirement | Phase | Design | Test |
|---|---|---|---|---|
| `FR-001` | Create and manage organizations with isolated canonical records | M | 02 §3; 03 §4 | T-003 |
| `FR-002` | Create and manage users within an organization | M | 03 §4 | T-004 |
| `FR-003` | Create `GLOBAL`, `PROJECT` and `PERSONAL` workspaces | M | 02 §3.3; 03 §4 | T-005 |
| `FR-004` | Represent four knowledge types: `FACT`, `NOTE`, `PLAYBOOK`, `DECISION` | M | 02 §6.3; 03 §8 | T-012 |
| `FR-005` | Create a knowledge item with an immutable initial revision | M | 02 §6.2; 03 §8 | T-010 |
| `FR-006` | Propose a revision to an existing item without altering the current approved revision | M | 04 §2.1, §9.2 | T-013 |
| `FR-007` | Retrieve an item with its current approved revision, claims and evidence | M | 08 §4.3; 07 §9 | T-014 |
| `FR-008` | List revisions of an item in order with authorship and hashes | M | 08 §6; 03 §8 | T-015 |
| `FR-009` | Represent typed entities: person, team, product, customer segment, policy, system, project, location, process, concept | M | 02 §5.2; 03 §7 | T-016 |
| `FR-010` | Attach aliases (names, emails, handles, acronyms, translations) to entities | M | 02 §5.4; 03 §7 | T-017 |
| `FR-011` | Resolve an alias deterministically when exactly one candidate exists | M | 02 §5.5 | T-018 |
| `FR-012` | Preserve ambiguity as `AMBIGUOUS` with candidates instead of merging | M | 02 §5.6; 03 §7 | T-019 |
| `FR-013` | Record entity merges with surviving identity, aliases and rationale | M | 02 §5.7; 03 §7 | T-021 |
| `FR-014` | Split an entity without rewriting historical revision links | M | 02 §5.8; 03 §7 | T-022 |
| `FR-015` | Represent structured claims with subject entity, predicate, typed object and qualifiers | M | 02 §7.1; 03 §8 | T-023 |
| `FR-016` | Support literal, numeric/unit, date, boolean and entity objects | M | 02 §7.2; 03 §8 | T-024 |
| `FR-017` | Represent temporal, geographic, conditional and exception qualifiers | M | 02 §7.3; 03 §8 | T-025 |
| `FR-018` | Represent ordinary text content where structured claiming is not appropriate | M | 02 §6.4; 03 §8 | T-026 |
| `FR-019` | Record evidence with source revision, locator, quote and extraction metadata | M | 06 §6; 03 §8 | T-027 |
| `FR-020` | Record typed relationships between items and entities | M | 02 §9; 03 §8 | T-028 |
| `FR-021` | Traverse approved relationships with bounded depth | M | 07 §6; 08 §4.4 | T-029 |
| `FR-022` | Submit proposals with an idempotency key | M | 04 §10; 08 §4.8 | T-033 |
| `FR-023` | Propose an update to an approved item | M | 08 §4.9 | T-034 |
| `FR-024` | Propose a relationship | M | 08 §4.10 | T-035 |
| `FR-025` | Report a conflict between claims | M | 08 §4.11; 03 §9 | T-036 |
| `FR-026` | Request verification of a revision | M | 08 §4.12 | T-037 |
| `FR-027` | Approve, reject or quarantine a proposal through a separately authorized operation | M | 08 §5; 04 §9.2 | T-038 |
| `FR-028` | Release quarantine with required evidence and a distinct role | M | 04 §8; 08 §5 | T-039 |
| `FR-029` | Resubmit a rejected proposal as a new proposal preserving the rejection history | M | 04 §8; 12 §3.2 S-29 | T-042 |
| `FR-030` | Mark evidence as requiring verification when a source revision changes | M | 06 §8; 09 §4.3 | T-043 |
| `FR-031` | Mark knowledge stale only when policy determines evidence no longer supports it | M | 04 §8; 09 §4.3 | T-044 |
| `FR-032` | Preserve historical evidence when a source disappears | M | 06 §10 | T-088 |
| `FR-033` | Ingest manual entries | M | 06 §2.1 | T-047 |
| `FR-034` | Ingest websites with URL and revision preservation | M | 06 §2.2 | T-048 |
| `FR-035` | Ingest PDF and plain-text documents | M | 06 §2.3 | T-049 |
| `FR-036` | Detect duplicate candidates asynchronously with review | M | 09 §3 | T-052 |
| `FR-037` | Full-text search over approved knowledge | M | 07 §4 | T-053 |
| `FR-038` | Trigram fallback for typos and partial matches | M | 07 §4.2 | T-054 |
| `FR-039` | Basic multilingual lexical retrieval with original language preserved | M | 07 §8 | T-055 |
| `FR-040` | Temporal queries over valid time and transaction time | M | 02 §11 | T-056 |
| `FR-041` | Metadata filters (type, workspace, status, authority, dates, entity) | M | 07 §5 | T-057 |
| `FR-042` | Retrieve structured results with status, authority, evidence and provenance | M | 07 §9; 08 §4.2 | T-058 |
| `FR-043` | Provide in-app notifications for defined event types | M | 10 §5; 03 §9 | T-059 |
| `FR-044` | Provide audit history browsing with filtering | M | 10 §7; 03 §13 | T-060 |
| `FR-045` | Handle erasure requests with crypto-shredding and tombstones | P5 | 05 §8; 03 §9 | T-061 |
| `FR-046` | Ingest conversations (Slack, email, transcripts) | P6 | 06 §2.1 | T-062 |
| `FR-047` | Ingest external business systems and generic APIs with incremental sync | P6 | 06 §2.1 | T-063 |
| `FR-048` | Semantic retrieval with pgvector | P7 | 07 §10 | T-064 |
| `FR-049` | AI-assisted contradiction resolution and consolidation proposals | P7 | 09 §1, §5 | T-065 |
| `FR-050` | Markdown or snapshot projections when a consumer exists | P8 | 11 §4 | T-066 |

## 4. Integrity requirements

| ID | Requirement | Phase | Design | Test |
|---|---|---|---|---|
| `INT-001` | Every record carries `organization_id` | M | 03 §4, §13 | T-003 |
| `INT-002` | Content hash uses a versioned canonicalization with a defined field set | M | 02 §12; 05 §6 | T-006, T-007 |
| `INT-003` | An approval is inapplicable if content hash or revision differs | M | 04 §9.1 | T-067 |
| `INT-004` | No `UPDATE`/`DELETE` on immutable tables | M | 03 §12 | T-011 |
| `INT-005` | `current_revision_id` changes only via compare-and-swap on expected revision | M | 04 §9.2 | T-069 |
| `INT-006` | Concurrent approvals cannot both become current | M | 04 §9.2 | T-032 |
| `INT-007` | Same idempotency key + same fingerprint replays original response | M | 04 §10 | T-070 |
| `INT-008` | Same key + different fingerprint is rejected | M | 04 §10 | T-071 |
| `INT-009` | Rejected entity merge leaves no partial link rewrites | M | 02 §5.7 | T-072 |
| `INT-010` | Job execution is idempotent under redelivery and restart | M | 09 §2.3 | T-073 |
| `INT-011` | No operation overwrites a newer revision silently | M | 04 §9.2 | T-074 |
| `INT-012` | Audit events are append-only and hash-chained | M | 03 §12; 05 §7 | T-075 |
| `INT-013` | Historical revisions remain retrievable after supersession | M | 02 §11; 04 §3 | T-076 |
| `INT-014` | Contradictory claims are surfaced, never silently merged | M | 02 §7.5; 09 §3 | T-077 |
| `INT-015` | Private knowledge cannot be promoted by an agent | M | 02 §3.4; 04 §8 | T-078 |
| `INT-016` | Authority, confidence and verification are stored separately | M | 02 §13; 03 §8 | T-079 |
| `INT-017` | Raw self-reported model confidence is never treated as probability of truth | M | 02 §13.2; 07 §7 | T-080 |
| `INT-018` | Machine translations are marked non-authoritative | M | 07 §8; 02 §13.3 | T-081 |
| `INT-019` | Source revision content hashes are stable under canonicalization | M | 06 §4.1 | T-083 |
| `INT-020` | Re-importing identical content creates no duplicate source revision or item | M | 06 §4.2 | T-082 |
| `INT-021` | Verification runs record policy, inputs, outcome and revision hash | M | 09 §4; 03 §9 | T-084 |
| `INT-022` | A source changing does not by itself falsify knowledge | M | 04 §8; 06 §8 | T-087 |
| `INT-023` | Expired policies are flagged, not deleted | M | 09 §4.3 | T-085 |
| `INT-024` | Duplicate consolidation requires review | M | 09 §5 | T-086 |
| `INT-025` | All derived artifacts reconstructible from canonical records | M | 11 §4 | T-002 |

## 5. Security requirements

| ID | Requirement | Phase | Design | Test |
|---|---|---|---|---|
| `SEC-001` | Authenticate every API and MCP request | M | 08 §2; 05 §4 | T-235 |
| `SEC-002` | Authorize every sensitive operation at execution time | M | 05 §6; 03 §11 | T-202 |
| `SEC-003` | Enforce organization isolation on every query | M | 03 §13; 05 §3 | T-200 |
| `SEC-004` | Enforce workspace and personal-scope isolation | M | 03 §13; 05 §3.2 | T-201 |
| `SEC-005` | RLS enabled and forced on tenant tables | M | 03 §13 | T-236 |
| `SEC-006` | Tenant context set with `SET LOCAL` inside a transaction | M | 03 §14 | T-220 |
| `SEC-007` | Runtime DB role lacks `BYPASSRLS` and table ownership | M | 03 §1; 05 §3.4 | T-237 |
| `SEC-008` | Migrations use a separate tightly controlled DB role | M | 11 §5 | T-308 |
| `SEC-009` | Agent cannot approve its own proposal | M | 04 §13; 08 §5 | T-205 |
| `SEC-010` | Agent cannot grant itself permissions | M | 05 §5 | T-203 |
| `SEC-011` | Service identity cannot impersonate a human reviewer | M | 04 §13; 05 §5 | T-207 |
| `SEC-012` | No unrestricted DB access exposed to agents | M | 08 §4.1; 05 §5 | T-208 |
| `SEC-013` | Revocation takes effect within a defined bound (target: same transaction for tokens, ≤60s for cached grants) | M | 05 §4.4 | T-212 |
| `SEC-014` | Credentials encrypted at rest; only hashes/prefixes stored in DB | M | 05 §4.3; 03 §5 | T-214 |
| `SEC-015` | Credential rotation and expiry supported | M | 05 §4.3 | T-215 |
| `SEC-016` | Authorization errors do not leak existence of unauthorized records | M | 08 §9 | T-216 |
| `SEC-017` | Imported content is untrusted and never executable | M | 06 §9; 05 §6 | T-228 |
| `SEC-018` | Injection scanning is a signal only, never an authorization boundary | M | 06 §9.2; 05 §6.2 | T-217 |
| `SEC-019` | Hard ACL filter before approximate vector retrieval | P7 | 07 §10 | T-501 |
| `SEC-020` | No observable score/count side channel from unauthorized vectors | P7 | 07 §10.3 | T-502 |
| `SEC-021` | Tenant context cannot leak across pooled connections | M | 05 §3.3; 03 §14 | T-220 |
| `SEC-022` | Audit history cannot be edited or deleted by application roles | M | 03 §12; 05 §7 | T-221 |
| `SEC-023` | Audit events contain no plaintext sensitive content | P8 | 05 §7.2; 11 §7 | T-222 |
| `SEC-024` | Backups encrypted and access-controlled | P8 | 11 §6 | T-223 |
| `SEC-025` | No cross-tenant search results under any filter combination | M | 07 §2, §10 | T-224 |
| `SEC-026` | Rate limits and cost caps enforced per agent and per org | M | 08 §8; 11 §8 | T-225 |
| `SEC-027` | Circuit breaker and kill switch halt agent activity | M | 08 §8.1; 09 §6 | T-226 |
| `SEC-028` | Loop detection for repeated identical agent calls | M | 08 §8.3 | T-227 |
| `SEC-029` | Malicious documents cannot cause unauthorized tool invocation | M | 06 §9; 05 §6 | T-228 |
| `SEC-030` | Prompt injection in retrieved text cannot authorize actions | M | 05 §6; 08 §7 | T-229 |
| `SEC-031` | Idempotency key cannot be replayed by another actor | M | 04 §10 | T-230 |
| `SEC-032` | Erasure keys destroyed verifiably | P5 | 05 §8.2 | T-231 |
| `SEC-033` | Admin access is audited | M | 05 §7; 11 §7 | T-232 |
| `SEC-034` | Separated duties for submit and approve under default policy | M | 04 §13 | T-233 |
| `SEC-035` | Unauthorized deletion attempts recorded and rejected | M | 03 §12; 04 §14 | T-234 |

## 6. Operational requirements

| ID | Requirement | Phase | Design | Test |
|---|---|---|---|---|
| `OPS-001` | PostgreSQL-backed job queue with `FOR UPDATE SKIP LOCKED` | M | 09 §2.2 | T-300 |
| `OPS-002` | Leases with expiry and recovery | M | 09 §2.3 | T-301 |
| `OPS-003` | Bounded retries and dead-letter queue | M | 09 §2.4 | T-302 |
| `OPS-004` | Overlapping job prevention | M | 09 §2.2 | T-303 |
| `OPS-005` | Job cancellation | M | 09 §2.5 | T-304 |
| `OPS-006` | Execution history retained | M | 09 §2.1 | T-305 |
| `OPS-007` | Maintenance kill switch | M | 09 §6 | T-306 |
| `OPS-008` | Verification policies by category | M | 09 §4 | T-307 |
| `OPS-009` | Expand-and-contract migration safety | M | 11 §5 | T-308 |
| `OPS-010` | Backups with PITR, WAL archiving and encryption | P8 | 11 §6 | T-309 |
| `OPS-011` | Restore drills proving knowledge, history, evidence and permissions recover | P8 | 11 §6 | T-310 |
| `OPS-012` | Structured logs and metrics without sensitive content | M | 11 §7 | T-311 |
| `OPS-013` | Cost and usage reporting | M | 11 §8 | T-312 |
| `OPS-014` | Model-provider abstraction with structured outputs | M | 11 §3 | T-313 |
| `OPS-015` | System usable with all AI providers unavailable | M | 11 §3 | T-314 |
| `OPS-016` | Real PostgreSQL integration tests for RLS, concurrency, bitemporality | M | 12 §1 | T-315 |
| `OPS-017` | No Redis/BullMQ/external vector DB in MVP | M | 11 §1 | T-316 |
| `OPS-018` | No Markdown/projection sync in MVP | M | 11 §4 | T-317 |
| `OPS-019` | Source synchronization failure surfaced in UI | M | 10 §3.7 | T-318 |
| `OPS-020` | Slow/failed extraction does not block retrieval of existing knowledge | M | 07 §3 | T-319 |

## 7. UX requirements

| ID | Requirement | Phase | Design | Test |
|---|---|---|---|---|
| `UX-001` | Organization setup flow | M | 10 §3.1 | T-400 |
| `UX-002` | Workspace management | M | 10 §2 screen 2 | T-401 |
| `UX-003` | Knowledge browser by type/workspace/status | M | 10 §2 screen 3 | T-402 |
| `UX-004` | Search experience with filters | M | 10 §2 screen 4 | T-403 |
| `UX-005` | Knowledge detail showing evidence and revisions | M | 10 §2 screen 5 | T-404 |
| `UX-006` | Source management | M | 10 §2 screen 6 | T-405 |
| `UX-007` | Agent management with quotas and revocation | M | 10 §2 screen 7 | T-406 |
| `UX-008` | Permissions management | M | 10 §2 screen 8 | T-407 |
| `UX-009` | Review queue with assignment and priority | M | 10 §2 screen 9 | T-408 |
| `UX-010` | Side-by-side review of current, proposed, prior and evidence | M | 10 §3.3 | T-409 |
| `UX-011` | Reviewer sees exact hash and content being approved | M | 10 §3.3 | T-410 |
| `UX-012` | Conflict resolution screen | M | 10 §6 | T-411 |
| `UX-013` | Audit history browsing | M | 10 §7 | T-412 |
| `UX-014` | Integration settings | P6 | 10 §2 screen 12 | T-413 |
| `UX-015` | Maintenance and health dashboard | M | 10 §2 screen 13 | T-414 |
| `UX-016` | Usage and cost reporting | M | 10 §8 | T-415 |
| `UX-017` | Notification preferences | M | 10 §5 | T-416 |
| `UX-018` | Clear distinction between stale, false, unverified and superseded | M | 10 §4 | T-417 |

## 8. Non-functional requirements (design targets — owner confirmation required)

| ID | Requirement | Target | Owner decision |
|---|---|---|---|
| `NFR-001` | Search response latency for lexical queries | p95 < 500 ms at 100k approved revisions | `OQ-010` |
| `NFR-002` | Proposal submission latency | p95 < 300 ms | `OQ-010` |
| `NFR-003` | Availability of canonical retrieval without AI providers | Same as PostgreSQL availability | — |
| `NFR-004` | RPO | ≤ 5 minutes | `OQ-011` |
| `NFR-005` | RTO | ≤ 4 hours | `OQ-011` |
| `NFR-006` | Restore drill frequency | Monthly, plus after schema changes | `OQ-011` |
| `NFR-007` | Max organizations per deployment | Support 1 (recommended) and validate 100 | `OQ-002` |
| `NFR-008` | Max approved revisions per org for lexical design | 1,000,000 | `OQ-010` |
| `NFR-009` | Audit retention | ≥ 7 years, jurisdiction-dependent | `OQ-007` |
| `NFR-010` | Agent request budget default | 120 requests/minute/agent | `OQ-012` |
| `NFR-011` | Agent cost ceiling default | USD 5/day/agent, USD 100/day/org | `OQ-012` |
| `NFR-012` | Token revocation bound | Immediate for DB-stored tokens; ≤60 s for cached grants | `OQ-013` |

## 9. Coverage policy

- Every requirement MUST appear in `14-REQUIREMENTS-TRACEABILITY.md` with a design artifact and at least one test ID.
- Every test ID MUST exist in `12-ACCEPTANCE-AND-TEST-PLAN.md`.
- A requirement without a test is a design defect, not a documentation note.
- Deferred requirements (P6/P7/P8) MUST NOT be dependencies of MVP requirements.

## 10. Requirements that need owner authorization

| Item | Why |
|---|---|
| `NFR-001`…`NFR-012` | Numeric targets are engineering proposals without a measured workload. |
| `SEC-013`/`NFR-012` | Revocation bound depends on deployment architecture. |
| `NFR-009` | Audit retention is a legal/compliance decision. |
| `OQ-005` | Whether human self-approval is ever permitted (default: prohibited). |
