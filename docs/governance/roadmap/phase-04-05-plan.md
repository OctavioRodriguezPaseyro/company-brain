# Phase 4–5 implementation plan

**Status:** planning draft, 2026-12-22. This document authorizes nothing: each phase starts only with its own owner-signed charter (pattern: `docs/governance/phase1-implementation.md`).

**Inputs:** `08-MCP-AND-API-CONTRACTS.md`, `05-SECURITY-AND-PRIVACY.md`, `04-LIFECYCLE-AND-RBAC.md`, `09-JOBS-AND-MAINTENANCE.md`, `11-INFRASTRUCTURE-AND-OPERATIONS.md`, `15-OPEN-QUESTIONS-AND-RISKS.md`, with `03`, `13` and `01` cited where the design points there.

**Legend:** `†` marks a claim from a secondary source that must be confirmed against primary documentation before it is relied on. Sizes are rough planning estimates, not commitments: S ≤ 3 days, M ≤ 2 weeks, L > 2 weeks.

**Conflict to settle first:** the Phase 4 brief includes OAuth, while `08 §2.1` and `ADR-010` defer OAuth to "Phase 5+" and exclude it from Phases 1–4. `OQ-004` is the owner decision that resolves this; the plan keeps OAuth as a gated Phase 4 slice.

## Phase 4 — MCP server, agents, OAuth, credentials and budgets

### 4.1 Goal and scope

Goal: make Company Brain usable by external AI agents through MCP without creating a second authority, and operate agents as bounded, auditable identities.

| Scope | Design |
|---|---|
| MCP transport, tool surface, bootstrap instructions | `08 §1`, `§3`, `§4`, `§7` |
| Agent identity, credentials, scopes, revocation | `08 §2`; `05 §4`; `03 §5` |
| Agent boundaries, untrusted input, audit | `05 §5`, `§6`, `§7`; `04 §15` |
| Budgets, rate limits, loop detection, kill switches | `08 §8`; `09 §6`; `11 §8` |
| Errors, idempotency, retries | `08 §9`, `§10`; `04 §10` |
| Authorization and transaction context | `03 §11`, `§13`, `§14` |

### 4.2 Decided constraints (not re-opened here)

- **MCP is a projection of the same service layer and authorization functions as REST.** It is tool-only and cannot approve, quarantine, release, revoke, erase, manage grants or read audit history (`08 §1`, `§4.1`; `05 §5`; `ADR-009`).
- **Agent credentials are opaque and hashed at rest.** The `cbk_` plaintext is shown once; only prefix + SHA-256 are stored; default expiry 30 days; rotation overlap ≤ 24 h; revocation is checked per request (`05 §4.1`, `§4.4`; `03 §5`).
- **Scopes are an explicit allowlist.** `approve:*`, `quarantine:*`, `release:*`, `revoke:*`, `erase:*`, `audit:*`, `manage:*` are rejected at credential creation and by database CHECK (`08 §2.2`; `03 §5`).
- **An agent identity is never a reviewer identity** (`05 §4.2`; `04 §13`).
- **Every write tool requires an idempotency key** scoped to actor, with a JCS fingerprint (`08 §3`; `04 §10`).
- **Budgets, rate limits, loop detection, concurrency and kill switches are enforced before tool execution**; kill switches act before authorization (`08 §8`; `09 §6`; `11 §8`; `ADR-021`).
- **Tool calls are audited with argument fingerprints and result hashes, never raw sensitive content** (`08 §3`; `05 §7.2`).
- **Imported and retrieved content is data, not instructions**, and the bootstrap instructions say so (`05 §6`; `08 §7`).

### 4.3 Open decisions that must be settled first

| ID | Decision | Why it blocks | Recommendation |
|---|---|---|---|
| `OQ-004` | Is OAuth in Phase 4 or deferred? | `08 §2.1`/`ADR-010` defer it, but MCP 2026-07-28 authorization is OAuth 2.1-based | Do OAuth if MCP conformance is a release goal; otherwise ship the token MVP and record the deviation |
| `OQ-012` | Budget defaults and windowing | `usage_counters` semantics must be exact before release | Accept 120/min, 200k tokens/day, USD 5/agent, USD 100/org; token bucket per minute, UTC-day window for tokens/cost |
| `OQ-013` | Revocation bound | Determines cache design and the test | Accept immediate token check + ≤ 60 s cached grants |
| new | Authorization-server hosting | Own AS vs external IdP changes the OAuth slice | Prefer an existing IdP; build an AS only if none exists |
| new | Client registration mode | MCP prefers Client ID Metadata Documents; DCR is deprecated but common | CIMD first; DCR off by default |
| new | Token and credential lifetimes | 30-day agent tokens conflict with short-lived guidance for write scopes | Access ≤ 15 min, rotating refresh ≤ 8 h; standing tokens only for read-only or managed agents |
| new | MCP protocol version window | Tool schemas and auth behavior are versioned | Pin 2026-07-28; support N and N−1 |

### 4.4 External evidence

- **MCP authorization specification (2026-07-28)** — [modelcontextprotocol.io/specification/2026-07-28/basic/authorization](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization). HTTP MCP servers act as OAuth 2.1 resource servers: they MUST publish Protected Resource Metadata (RFC 9728), clients MUST send an RFC 8707 `resource` on authorization and token requests, servers MUST validate the token audience, and servers MUST NOT accept or pass through tokens issued for another resource. Applies because Company Brain's MCP server fronts powerful knowledge tools; audience binding and no-passthrough stop a token minted for another MCP server from being replayed here.
- **MCP security best practices** — [modelcontextprotocol.io/specification/2026-07-28/basic/security_best_practices](https://modelcontextprotocol.io/specification/2026-07-28/basic/security_best_practices). Covers confused deputy, token passthrough, session hijacking, state-handle binding and scope minimization. These map directly to `AT-005`, `AT-012` and `AT-015` in `05 §10`.
- **RFC 8707, Resource Indicators** — [rfc-editor.org/rfc/rfc8707.html](https://www.rfc-editor.org/rfc/rfc8707.html). The `resource` value is an absolute URI with no fragment; the authorization server should audience-restrict the token; a multi-tenant resource URI should include the tenant-identifying path; multiple audiences weaken isolation. Applies directly: with one deployment per organization, the canonical MCP resource URI should include the organization, and a token should have exactly one audience.
- **OAuth 2.1 draft** (`draft-ietf-oauth-v2-1-13`) — [datatracker.ietf.org/doc/html/draft-ietf-oauth-v2-1-13](https://datatracker.ietf.org/doc/html/draft-ietf-oauth-v2-1-13). Requires PKCE for public clients, exact redirect matching, no implicit or password grants, and refresh-token rotation for public clients. This is the baseline the MCP spec builds on.
- **Agent credential practice (secondary guidance)** — [andrew.ooo: short-lived credentials](https://andrew.ooo/answers/short-lived-credentials-for-ai-agents-best-practices-2026), [kahma.io: agent credential vault](https://kahma.io/knowledge/what_are_the_best_practices_for_an_ai_agent_credential_vault_in_2026.php). Recommends brokered, task-scoped, short-lived, audience-restricted credentials with delegation-chain claims, and no standing root key inside the agent. Applies as pressure to shorten the 30-day default for write scopes; it is guidance, not a standard†.
- **Rate and budget limiting (secondary guidance)** — [Opencontroller: token bucket vs sliding window](https://opencontroller.lyzr.com/blog/token-bucket-vs-sliding-window-rate-limits-for-llm-traffic), [Misar: agent rate limits](https://www.misar.blog/@synor/articles/ai-agent-rate-limiting). Token buckets fit bursty agent traffic; hard daily budgets need fixed or sliding windows; limiters must be centralized and paired with concurrency caps and dollar kill switches. This matches `08 §8.1` and argues for one transactional reservation path rather than per-process limiter state†.

### 4.5 Implementation slices (dependency order)

**P4-1 Agent registry and credential lifecycle** (M)
- Deliverable: `/v1/agents` registry, credential issue/rotate/revoke, effective-access endpoint, scope validation, overlap trigger, audit events.
- Acceptance: plaintext token returned once and never stored (`T-214`); forbidden scope rejected with no row (`T-205`); overlap > 24 h rejected (`T-215`); revoked credential fails on the next request (`T-212`); a `SUSPENDED` agent gets `AGENT_SUSPENDED` before tool execution; no token in logs or audit.

**P4-2 MCP server skeleton and read tools** (L)
- Deliverable: Streamable HTTP endpoint, `initialize` with the `08 §7` instructions, exactly the six read tools, schema validation, error mapping, `NOT_FOUND` for unauthorized IDs, fingerprint audit, non-executable-data framing.
- Acceptance: `tools/list` matches `08 §4.1` and has no approval or management tool (`T-205`, `T-208`); cross-workspace IDs return `NOT_FOUND`, not `FORBIDDEN` (`T-216`); every call has a `requestId` and an audit event (`T-235`); `get_source` marks output `nonExecutableData` and redacts secret-like strings; injected text cannot change tools or authorize anything (`T-229`); pooled-connection interleaving leaks nothing (`T-220`); the endpoint stays feature-flagged off in shared environments until P4-3 lands.

**P4-3 Budgets, rate limits, loop detection and kill switches** (M)
- Deliverable: `usage_counters` reservation/release, `RATE_LIMITED` with `retryAfterMs`, `QUOTA_EXCEEDED`, concurrency 4, loop circuit, org/agent kill switches.
- Acceptance: request 121 in a minute → `RATE_LIMITED` (`T-225`); daily token/cost ceiling → non-retryable `QUOTA_EXCEEDED` plus notification (`T-226`); five identical fingerprints in 60 s open the circuit and emit `agent.circuit_open` (`T-227`); never more than four calls in flight; kill switch returns `ORG_KILL_SWITCH`/`AGENT_SUSPENDED` before authorization and side effects; a forced failure after reservation releases the unit and counters reconcile.

**P4-4 MCP write tools and idempotency** (M)
- Deliverable: `propose_knowledge`, `propose_update`, `propose_relationship`, `report_conflict`, `request_verification`, sharing the Phase 1 service layer.
- Acceptance: same key + same fingerprint replays the stored response and status; a different fingerprint → `IDEMPOTENCY_CONFLICT` (`T-070`, `T-071`); stale `expectedCurrentRevisionId` → `STALE_REVISION` with no revision; proposals appear in the human review queue; an agent cannot approve anything (`T-205`); duplicate conflict reports return the existing conflict.

**P4-5 OAuth 2.1 resource-server conformance (gated by `OQ-004`)** (L)
- Deliverable: Protected Resource Metadata, AS discovery/integration, RFC 8707 `resource` with exact audience validation, PKCE, scope mapping to the existing actor/scope model, refresh rotation, revocation, step-up `insufficient_scope`. With an external IdP: claims mapping and client-registration policy.
- Acceptance: 401 carries `WWW-Authenticate` with `resource_metadata`; wrong or missing `aud` rejected; tokens for another MCP server rejected; no token passthrough; PKCE S256 required; insufficient scope → 403 `insufficient_scope` with required scopes; refresh reuse revokes the family; OAuth identity maps to the same AGENT actor and scopes, and approval endpoints stay `FORBIDDEN`.

**Release gate:** `08 §11` checked item by item; every agent-relevant attack in `05 §10` (`AT-005`, `AT-006`, `AT-012`, `AT-015`, `AT-024`) has an executed negative test; no secret appears in logs, errors or audit.

### 4.6 Risks and mitigations

| Risk | Sev | Mitigation |
|---|---|---|
| Token theft or replay | High | Hashed storage, short expiry, audience binding, per-request revocation, no tokens in logs |
| Confused deputy or token passthrough | High | Single audience, reject foreign tokens, never forward caller tokens upstream |
| Prompt injection via tool results | High | Data framing, no approval tools, server-side authorization, schema-validated tools |
| Budget bypass by concurrency | High | Transactional reservation, unique window row, compensating release, concurrency test |
| Over-privileged agent or scope creep | High | Allowlist, DB CHECKs, effective-access report, least-privilege defaults |
| OAuth discovery SSRF | Medium | Allowlist PRM/AS URIs; never fetch arbitrary URLs from token claims |
| MCP session hijacking | Medium | Bind session to authenticated identity, rotate IDs, validate Origin |
| Expensive-call abuse | Medium | Rate limits plus schema caps (`limit` ≤ 100, `maxChars` ≤ 20 000) |

### 4.7 Not in this phase

- Any MCP tool that approves, rejects, quarantines, releases, revokes, erases, manages grants or reads audit history (`08 §4.1`).
- Per-user OAuth grants and consent UI if `OQ-004` defers OAuth; sender-constrained tokens (DPoP) unless the OAuth decision adopts them.
- Connectors and external systems (Phase 6), semantic/vector retrieval (Phase 7), autonomous maintenance (Phase 7).
- Multi-tenant SaaS controls (`OQ-002`), billing or a public agent marketplace.
- Changes to the approval CAS, RBAC matrix or agent permission set.
- Production deployment or onboarding of real external agents.

## Phase 5 — erasure execution and KMS crypto-shredding

### 5.1 Goal and scope

Goal: execute approved erasure requests so personal content becomes unrecoverable while company knowledge, provenance and the hash-chained audit stay intact and verifiable.

| Scope | Design |
|---|---|
| Erasure decision and mechanism | `05 §8.1`–`§8.4`; `ADR-012` |
| Departure vs erasure | `05 §8.5` |
| Key references and ciphertext columns | `03 §4`, `§8` |
| Erasure request records and review | `03 §9`; `04 §6`, `§11`, `§15` |
| Audit minimization and immutability | `05 §7`; `03 §12` |
| Backups, restore and key copies | `11 §6` |
| Secret handling and rotation | `05 §4.3` |
| Legal questions and risks | `15 §2`, `§3`; `OQ-007`, `OQ-011`; `RSK-006`, `RSK-007`, `RSK-014` |

### 5.2 Decided constraints (not re-opened here)

- **Crypto-shredding plus tombstoned authorship.** Immutable history is never row-deleted, and audit history is never rewritten (`05 §8.1`, `§7.3`; `ADR-012`).
- **Per-user KEK, per-record DEK wrapped by it.** Ciphertext columns store `wrapped_dek` and `key_id`; the `CH-CANON-v1` hash is computed over plaintext at write time (`05 §8.2`; `03 §8`).
- **Company-owned knowledge stays under the organization key** and is not deleted by user erasure (`05 §8.2` item 3).
- **Erasure is a reviewed workflow** requiring `erase`, with a legal-hold flag and its own review task; departure is not erasure (`05 §8.5`; `04 §11`; `03 §9`).
- **Backup copies of destroyed keys are destroyed too**, so a restore cannot resurrect erased data (`05 §8.2` item 5; `11 §6.1`).
- **KMS deletion policy must make destruction verifiable and irreversible** (`05 §8.4`).
- **Audit metadata carries no plaintext personal content** (`05 §7.2`, `§8.2` item 6; `03 §12`).

### 5.3 Open decisions that must be settled first

| ID | Decision | Why it blocks | Recommendation |
|---|---|---|---|
| `OQ-007` | Jurisdiction and legal validity of crypto-shredding | Explicit production gate; design is engineering-level only | Obtain counsel's written position before release; record residual risk |
| `OQ-011` | Audit, backup and retention numbers | Sets what may be kept and for how long | Confirm 7-year audit target and backup windows before the policy pack |
| new | KMS provider and key-policy ownership | Determines IAM, waiting period, replicas, cost | Choose one provider per deployment; keys in a dedicated account/project |
| new | Destruction timing and status semantics | AWS waiting period is 7–30 days; GDPR says without undue delay | Disable immediately, schedule shortest acceptable deletion; `EXECUTED` only after final destruction (or map the wait onto existing `erasure_status`, else a charter-approved migration) |
| new | Key rotation vs destruction | Rotation keeps old versions for decryption and is not erasure | Destroy every version and replica on erasure; never rotate away a key that still protects un-erased data |
| new | Legacy plaintext rows | Encrypt-at-write cannot protect rows written before Phase 5 | Backfill mutable fields where possible; obtain legal assessment for immutable residuals |
| new | Legal-hold integration and authority | A hold must stop key destruction, and only legal may clear it | Enforce in the executor; two-person release |
| new | Audit metadata linkability | `actor_id` and tombstones may remain pseudonymous personal data | Minimize, or key metadata with a salt destroyed at erasure; legal review |

### 5.4 External evidence

- **AWS KMS: deleting keys** — [docs.aws.amazon.com/kms/latest/developerguide/deleting-keys.html](https://docs.aws.amazon.com/kms/latest/developerguide/deleting-keys.html). Customer-managed keys require a waiting period of 7–30 days (default 30); a key pending deletion cannot be used; deletion is irreversible; CloudTrail records scheduling and deletion; multi-Region replica keys must all be deleted. Applies: erasure has a legally awkward waiting window, all replicas must be enumerated, and use during the window must alarm.
- **GCP KMS: destroy and restore key versions** — [docs.cloud.google.com/kms/docs/destroy-restore](https://docs.cloud.google.com/kms/docs/destroy-restore). Destruction is scheduled, not immediate, and can be restored during the window; data encrypted with a destroyed version is considered crypto-shredded. Reported defaults are 30 days with a 24-hour minimum†. Applies: same waiting-window problem, plus IAM deny and two-person control on destroy.
- **AWS KMS: key rotation** — [docs.aws.amazon.com/kms/latest/developerguide/rotate-keys.html](https://docs.aws.amazon.com/kms/latest/developerguide/rotate-keys.html). Rotation affects new operations while old backing keys remain available to decrypt existing ciphertext; it does not re-encrypt existing data. Applies: rotation must never be mistaken for erasure, and erasure must destroy every version.
- **NIST SP 800-88 Rev. 1** — [csrc.nist.gov/pubs/sp/800/88/r1/final](https://csrc.nist.gov/pubs/sp/800/88/r1/final). Recognizes cryptographic erase as a media-sanitization method. Applies as engineering justification; it is not a legal conclusion.
- **GDPR Article 17** — [gdpr-info.eu/art-17-gdpr/](https://gdpr-info.eu/art-17-gdpr/). Requires erasure without undue delay, and Art. 17(3) excepts processing needed for a legal obligation or legal claims. Applies: audit retention needs a documented basis, and the workflow must evaluate exceptions and legal hold rather than erase blindly.
- **Crypto-shredding in immutable logs (secondary)** — [AuditKit: crypto-shredding and the right to erasure](https://api.auditkit.dev/blog/crypto-shredding-immutable-logs-right-to-erasure). The chain commits to `hash(salt ∥ payload)`; deleting salt and payload leaves the chain verifiable. Applies: this matches Company Brain's hash-chained audit, and any personal metadata needs its own keyed transformation.
- **EDPB coordinated enforcement on erasure (reported†)** — [ingenire: GDPR Article 17 in multi-tenant PostgreSQL](https://ingenire.com/blog/gdpr-article-17-database-deletion-multi-tenant). Reports average compliance and widespread confusion of pseudonymisation with anonymisation. Applies: a tombstoned row is still personal data when linkable, so key destruction must remove linkability and backups must not restore it.
- **PostgreSQL erasure practice (secondary)** — [PostgreSQL SME Cookbook: retention and legal holds](https://postgresql.codeguides.io/product-collaboration/data-retention-and-legal-holds). Recommends two-stage tombstone-then-purge for mutable data, partition drops for logs, and HMAC pseudonyms with a pepper. Applies: immutable tables need encryption-at-write, while mutable tables can be scrubbed transactionally at execution.

### 5.5 Implementation slices (dependency order)

**P5-1 Legal and policy gate** (M) — runs from day one; blocks release, not design.
- Deliverable: owner/legal decision record closing `OQ-007` and confirming `OQ-011`; retention matrix per data class; erasure policy (grounds, Art. 17(3) exceptions, legal hold, response timeline); statement on whether crypto-shredding is accepted as erasure in the target jurisdictions; DPIA inputs.
- Acceptance: signed record naming jurisdiction(s), a retention basis and erasure path per data class, the legal-hold procedure, and explicit residual risks. No Phase 5 production release without it.

**P5-2 Key hierarchy and crypto service** (L)
- Deliverable: key registry (forward migration), KMS adapter (generate/wrap/unwrap/describe/disable/schedule-destroy), per-user KEK and org KEK, encrypt-on-write for revisions, evidence and erasure-map fields, hash-over-plaintext, key state machine, fail-closed behavior.
- Acceptance: encrypt → store → decrypt round trip; decrypt fails when the key is disabled; rotation preserves decryption of old ciphertext; no plaintext or key material in logs or errors; `CH-CANON-v1` matches the pre-encryption plaintext; KMS timeout yields `SOURCE_UNAVAILABLE` with no plaintext fallback; personal-workspace content uses the user key and global content the org key (classification test).

**P5-3 Erasure request workflow** (M)
- Deliverable: `POST /v1/erasure-requests`, `ERASURE` review task, approve/reject with `erase`, legal hold, idempotent destruction intent, audit events.
- Acceptance: non-`erase` actor gets `FORBIDDEN`; requester cannot approve their own request (separation of duties); legal hold blocks key destruction; approval creates exactly one destruction intent; replay is safe; `erasure.executed` is emitted only after the final state (`T-231`, workflow half).

**P5-4 Erasure executor and key destruction** (L)
- Deliverable: an `erasure_execute` job kind (new kind; forward migration) in two phases: (1) one database transaction tombstones mutable identity fields, revokes credentials and memberships, marks review references and records the destruction intent; (2) KMS disable plus scheduled destruction of all versions and replicas, with a reconciliation job and a verification probe.
- Acceptance: after destruction, decryption returns a KMS error while ciphertext remains and the audit chain still verifies (`T-221`); company knowledge authored by the subject remains readable via the org key; `users.email`/`display_name` are tombstoned and credentials revoked; a restore of a pre-erasure backup cannot decrypt erased personal content (`T-069`); the org key can never be scheduled by this path (guard test); `key_destroyed_at`/`executed_at` and status are consistent; retries after KMS errors are idempotent.

**P5-5 Drills, monitoring and two-person control** (M)
- Deliverable: IAM deny on destroy except a break-glass role; two-person approval; alarms on pending deletion and on attempted use; key-inventory reconciliation; quarterly restore drill; incident runbook for accidental destruction.
- Acceptance: unauthorized destroy is denied in a test; the alarm fires; the restore drill documents that erased data stays erased; inventory shows every user key with owner and state; the runbook is exercised as a tabletop.

### 5.6 Risks and mitigations

| Risk | Sev | Mitigation |
|---|---|---|
| Crypto-shredding not legally accepted as erasure | High | P5-1 gate; documented basis; legal hold; explicit residual acceptance |
| Accidental key destruction (data loss) | High | Least-privilege IAM, deny policy, two-person control, waiting period, alarms, break-glass |
| Rotated versions or replicas survive | High | Inventory reconciliation; destroy all versions and replicas; post-destruction probe |
| Backup restores erased identifiers | High | Re-apply erasure tombstones before restored data is accessible; encrypt identity fields; retention limits |
| KMS outage or region loss | High | Org knowledge unaffected; personal content unavailable; DR plan and documented behavior |
| Misclassified personal content under the org key | High | Classification rule, automated `key_id` vs workspace check, reviewer evidence |
| Legacy plaintext in immutable rows | Medium | Backfill mutable fields, legal assessment of residuals, minimize new plaintext |
| Over-erasure of the organization key | High | Executor asserts subject key ≠ org key; dedicated key scopes; test |
| Sole owner or reviewer erased | Medium | Transfer ownership and review duties before execution |
| Audit metadata remains linkable | Medium | Minimize; keyed HMAC with a destroyed salt; legal review |

### 5.7 Not in this phase

- Deleting or rewriting immutable revisions, evidence or audit events (`05 §8.1`, `§8.3`).
- Hard deletion of company knowledge; user erasure does not erase org-key content.
- Production PITR and backup automation (Phase 8); Phase 5 verifies restore behavior using the drill harness.
- Vector/embedding erasure (Phase 7); the erasure design must be revisited when embeddings exist.
- BYOK, HSM or external key stores; multi-tenant key partitioning (`OQ-002`).
- Providing legal advice; this phase tracks counsel's decision.
- Automated retention or partition drops for logs.

## Cross-phase sequencing and gates

1. **Gate A:** `OQ-004` owner decision before P4-5 begins. Without it, Phase 4 ships the token MVP and records the MCP deviation.
2. **Gate B:** `OQ-007` and `OQ-011` signed off (P5-1) before any Phase 5 production release.
3. **Gate C:** two-person key-destruction control and alarms operational before the first real erasure.
4. **Gate D:** a restore drill proves erased content cannot return (`T-069`) before Phase 5 release.
5. **Gate E:** no capability from the Phase 1 charter exclusion list is introduced without a new owner authorization (`phase1-implementation.md` change-control rule 6).
