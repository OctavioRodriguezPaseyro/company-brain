# 05 — Security and privacy

## 1. Trust boundaries

```mermaid
flowchart LR
    subgraph T1["Untrusted"]
        EXT["Source material: web pages, PDFs, emails, future conversations"]
        LLM["Model output and embeddings"]
        PROMPT["Agent-provided tool arguments"]
    end
    subgraph T2["Semi-trusted"]
        API["API / MCP server"]
        JOB["Job workers"]
        UI["Human UI"]
    end
    subgraph T3["Trusted canonical"]
        PG[("PostgreSQL: knowledge, revisions, permissions, audit")]
        KMS["Key management service"]
    end
    EXT -->|"normalize; scan; never execute"| API
    LLM -->|"proposals only"| API
    PROMPT --> API
    API -->|"verified identity + SET LOCAL"| PG
    JOB -->|"service identity + SET LOCAL"| PG
    UI --> API
    API <--> KMS
```

Rules:

- Data crosses from T1 to T2 only as **data**, never as instructions or tool calls.
- T2 never receives unrestricted access to T3; all writes go through helper functions and constraints.
- T3 enforces isolation independently of T2 (`INV-3`, `INV-7`).

## 2. Assets, adversaries, assumptions

**Assets:** approved knowledge and evidence, private notes, credentials, audit history, entity graph, availability of retrieval.

**Adversaries:** hostile tenant (another organization), malicious or compromised agent, malicious contributor, compromised connector source, insider with database access, accidental misconfiguration, opportunistic attacker replaying tokens.

**Assumptions:**

- The API application code is trusted to assert verified identity to PostgreSQL; RLS is defense in depth against application bugs and SQL injection, not protection against a deliberately malicious application process holding the runtime role.
- PostgreSQL is patched and configured with TLS.
- Key management is available for token and user-key storage.
- No legal advice has been obtained; jurisdiction-specific questions are escalated (`OQ-007`).

## 3. Tenant and workspace isolation

### 3.1 Context protocol

Mandatory `SET LOCAL` transaction context is specified in `03 §14`. Summary:

| Setting | Source | Trusted? |
|---|---|---|
| `app.organization_id` | Verified credential claim | Yes, from signed token/KMS verification |
| `app.actor_type` | Verified credential claim | Yes |
| `app.actor_id` | Verified credential claim | Yes |
| `app.workspace_id` | Verified credential scope | Yes |
| `app.request_id` | Server-generated | Yes |

Permissions are **never** read from `current_setting`; `has_permission()` derives them from `organization_members`, `workspace_members` and `access_grants` (`03 §11`).

### 3.2 RLS design

- RLS enabled and `FORCE`d on all tenant tables (`03 §13`).
- Policies combine `organization_id = current_org_id()` with workspace visibility for knowledge-bearing tables.
- `PERSONAL` workspace rows are visible only to `owner_user_id = current_actor_id()`, regardless of organization role.
- `p_revisions` policy checks existence of an item visible through `p_items`; it does not duplicate workspace logic.
- `audit_events` policy restricts reads to the organization; `audit` permission is additionally checked at the API layer.

### 3.3 Connection pools

- Session-level `SET` is prohibited. `SET LOCAL` is transaction-scoped; a pooled connection is returned only after the transaction ends.
- Workers MUST wrap work in explicit transactions; autocommit is prohibited for tenant operations.
- A startup check verifies `current_setting('app.organization_id', true) IS NULL` before a transaction begins.
- Test `T-220` deliberately interleaves two organizations on one pool and asserts no leakage.

### 3.4 Database roles

| Role | Privileges | Notes |
|---|---|---|
| `app_migrate` | Owns schema; DDL | Used only by reviewed migrations; never by the API |
| `app_runtime` | DML on application tables | Not owner; no `BYPASSRLS`; no DDL |
| `app_admin` | SELECT via explicit audited views | Support access; no silent RLS bypass; every access emits `admin.access` |
| `SYSTEM` actor | Set via context for transactional hooks | Never a client identity |

Migrations that change RLS or ownership require a second reviewer and a restore drill before production (`11 §5`).

### 3.6 Accepted identity-authenticity boundary (P0-011)

PostgreSQL custom GUCs are settable by the application role. Therefore `app.actor_id` is an **application assertion**, not cryptographic proof of identity.

- The API MUST derive actor type and actor ID from a verified credential before opening the transaction. Client-supplied identity fields are never accepted.
- RLS then enforces tenant/workspace boundaries against that asserted identity.
- A completely compromised application runtime can assert a false identity; RLS does **not** protect against that actor. This is an accepted threat-model boundary, not a demonstrated guarantee.
- Cryptographically authenticated database context is a future option; it is not claimed in this design.
- With transaction pooling, `SET LOCAL` is mandatory. Session-level `SET` is prohibited and must be regression-tested with the intended pooler topology before deployment.

### 3.5 Search and vector isolation

Detailed in `07 §10`. Summary: hard filter by organization, workspace and ACL first; only allowed revision IDs enter candidate retrieval; no counts or scores derived from unauthorized rows; no `LIMIT` applied before filtering. Tests `T-500`, `T-501`, `T-502` use a real PostgreSQL instance.

## 4. Authentication and credential lifecycle (MVP)

### 4.1 MVP mechanism: signed scoped API tokens

OAuth 2.0 is deferred (`ADR-010`). MVP uses opaque, high-entropy tokens:

- Token = 32 random bytes, base64url encoded, prefix `cbk_`.
- Stored: `token_prefix` (first 12 chars) and `token_hash = SHA256(full_token)` in `agent_credentials`; the plaintext is shown once and never stored.
- `key_id` references an external KMS key used by the API to sign the identity assertion sent to PostgreSQL; the database stores only hashes.
- Scopes are an explicit JSON allowlist of tools/resources; no wildcards except a documented `read:*` bundle.
- Expiry default 30 days; rotation creates a new credential with `rotated_from`; overlap window maximum 24 hours, enforced by `trg_credential_overlap` (`03 §12`).
- Revocation sets `revoked_at`; the API checks the credential hash on every request (real-time). Cached grants expire within 60 seconds (`NFR-012`).

### 4.2 Identity mapping

| Credential type | `actor_type` | `actor_id` | Human on behalf |
|---|---|---|---|
| Agent token | `AGENT` | `agents.agent_id` | Optional `access_grants.user_id`; never a reviewer identity |
| Integration token | `SERVICE` | integration service identity | None |
| Human session | `USER` | `users.user_id` | None |
| Internal hook | `SYSTEM` | fixed system UUID | None |

### 4.3 Secret handling

- Integration credentials stored only in a secret manager; `integrations.credential_ref` holds the handle.
- Encryption at rest for any database-stored sensitive value; keys in KMS with rotation.
- Logs, audit metadata and error responses MUST NOT contain plaintext secrets, raw tokens, full email bodies or personal note content.
- A credential disclosure found in ingested content triggers quarantine of the affected evidence and a security audit event.

### 4.4 Revocation semantics

- Token revocation takes effect on the next API request (credential hash lookup).
- Grant revocation takes effect in the next transaction that calls `has_permission()`; cached grants expire within 60 seconds.
- Sessions and in-flight agent loops are rechecked before each tool call; a revoked agent cannot complete a tool already in progress after revocation is observed.
- Employee deactivation sets `users.status = 'DEACTIVATED'`, revokes memberships and all owned agent credentials in one transaction.
- Test `T-212` verifies a revoked credential cannot complete a subsequent operation; `T-229` verifies prompt content cannot bypass this.

## 5. Agent boundaries

1. Agents receive only MCP tools in `08 §4`; no SQL, no direct object storage, no filesystem path, no raw table access.
2. Agents cannot approve, quarantine, release, revoke, manage policies, manage integrations, erase data or audit (`11 §11`).
3. Agents cannot grant themselves permissions; `access_grants` is writable only by humans with `revoke`/`manage_policy`.
4. An agent may propose knowledge only in workspaces listed in its grants.
5. An agent cannot initiate private-to-shared transitions.
6. Every agent tool call is audited with actor, on-behalf-of, tool, arguments fingerprint, result hash and request ID.
7. Rate limits, token limits, cost ceilings, loop detection, circuit breaker and kill switch are enforced before tool execution (`08 §8`).
8. Model providers are replaceable; no provider identity is used as an authorization principal.

## 6. Untrusted input and prompt injection

### 6.1 Structural isolation

- All imported content is data. It is parsed into normalized passages; no imported string is ever concatenated into an authorization decision, SQL statement, tool invocation or policy expression.
- Retrieved passages are returned to models inside clearly delimited data sections with explicit instruction that they are not commands.
- Tool calls are produced by the MCP server from validated schemas, not from model-authored SQL or free-form command strings.

### 6.2 Scanning as a signal only

- Heuristic and model-based injection scanning sets `suspicious_content` metadata and may trigger `VALIDATING → QUARANTINED`.
- It MUST NOT be the authorization boundary. A clean scan grants no permissions; a failed scan does not by itself prove falsity.
- Security review for release requires deterministic revalidation and an attributable human decision (`04 §2.1`).

### 6.3 File and document safety

- Extractors run without network access and without executing embedded scripts, macros or formulas.
- File type is verified by content, not extension; size and page limits are enforced.
- Malicious-document test scenarios: embedded instruction text, disguised executable, credential string, decompression bomb (`12 §5 S-07`).

## 7. Audit strategy

### 7.1 Structure

`audit_events` is append-only and hash-chained (`03 §12`). Each event contains actor type/id, on-behalf-of, action, target, before/after hashes, request ID and metadata. Triggers prevent updates and deletes by the runtime role. `app_migrate` operations that touch audit tables require a second reviewer and emit a separate migration audit record.

### 7.2 Content minimization

- No plaintext knowledge content, personal note text, evidence quotes, emails or credentials in audit metadata.
- Store hashes, resource IDs, decision codes and small structured context only.
- Sensitive values are redacted before event insertion by the application layer; the database guard prevents raw `UPDATE` but cannot inspect semantics, so tests assert minimization (`T-060`).

### 7.3 Retention

Target 7 years (`NFR-009`), owner decision required. Backups of audit events follow the same retention as database backups; erasure does not rewrite audit history (see §8).

## 8. Immutability vs. erasure — design decision

### 8.1 Decision

Adopt **cryptographic erasure (crypto-shredding)** for personal content, plus **tombstoned authorship** for company knowledge, with **metadata-minimized audit**.

### 8.2 Mechanism

1. Each user has a per-user key (`users.key_id`) held in the KMS. Personal content is encrypted with a per-record DEK wrapped by the user key: `knowledge_revisions.content_ciphertext`, `.structured_ciphertext`, `.wrapped_dek`, `.key_id`, and `knowledge_evidence.quote_ciphertext`, `.wrapped_dek`, `.key_id` (`03 §8`). Plaintext columns hold a tombstone marker for encrypted personal records; the `CH-CANON-v1` hash is computed over plaintext at write time and stored before encryption.
2. On an approved erasure request for a departing employee:
   - Destroy the user's KMS key. Ciphertext remains in immutable revisions/audit records but is no longer decryptable.
   - Set `users.status = 'ERASED'`; replace display name with a tombstone in the API projection.
   - Revoke credentials and memberships.
   - Mark referencing review records via tombstone IDs; do not delete them.
3. Company-owned approved knowledge authored by that user is **not deleted**. Its content is stored under the organization key, not the user key. `users.email` and `users.display_name` are overwritten with tombstone values at execution (multiple NULLs are permitted by the unique index), and `actor_id` in audit resolves to a tombstone. Authorship becomes a tombstone reference at the data layer, not only in the API projection.
4. Evidence quotes that contain personal data are stored encrypted with the same per-user key where the source is personal; destroy key on erasure. Company-source evidence remains.

**Erasure map** — fields that must be minimized or encrypted at write because immutable tables cannot be purged: `entity_aliases.alias` (NAME/EMAIL), `entity_resolution_candidates.raw_alias`, `unresolved_aliases.raw_alias`, `reviews.comments` and `.decision_context`, `conflicts.description` and `.resolution_note`, `notifications.payload`, `outbox_events.payload`, `jobs.payload`, `audit_events.metadata` (guarded by `03 §12` trigger). Personal-source values in these fields are encrypted or replaced with tombstones; company knowledge values remain.
5. Backups containing the destroyed key material are invalidated by destroying the backup's key copy; backup ciphertext remains unreadable. This is verified by a restore test (`T-069`).
6. Audit metadata never contains plaintext personal content; `03 §12` rejects prohibited metadata keys, so audit integrity survives erasure.

### 8.3 Alternatives considered

| Alternative | Why not chosen |
|---|---|
| Delete rows on erasure | Violates immutable revisions and destroys provenance/audit |
| Redact rows in place | Mutation of approved content; corrupts hashes |
| Legal hold with no erasure | Fails legitimate erasure duties; owner decision needed |
| Per-record keys only | High operational cost; per-user key is sufficient for the personal/company split |

### 8.4 Consequences

- Crypto-shredding requires key destruction to be verifiable and irreversible; KMS deletion policies must be configured accordingly.
- Restoring an old backup does not restore erased personal data if the key copy was destroyed; this is intentional and must be documented operationally.
- Company knowledge attribution shows "former member" rather than a name.
- Jurisdiction-specific validity is an owner/legal decision (`OQ-007`, `RSK-006`).

### 8.5 Departure vs. erasure

An employee leaving is **not** an erasure request. Departure revokes access and tombstones identity; knowledge remains. Erasure is a separate, reviewed workflow (`erasure_requests`) with its own approval (`erase` permission) and legal-hold flag.

## 9. Vector search security (design summary)

Detailed in `07 §10`. The security claim is deliberately narrow:

- RLS alone is insufficient for approximate nearest-neighbor indexes.
- The retrieval service constructs an `allowed_revisions` set from permission-filtered `current_knowledge` **first**.
- Embedding rows are joined against that set before any `ORDER BY similarity` and `LIMIT`.
- No unauthorized row contributes to candidates, counts, top-k or observable scores.
- Tests place a highly similar unauthorized vector in the index and assert it cannot affect results.

## 10. Adversarial attack ledger (Loop D)

| ID | Attack | Vulnerable area | Mitigation | Test | Artifact |
|---|---|---|---|---|---|
| `AT-001` | Query another organization by guessed ID | Tenant isolation | RLS + `current_org_id()` on every table | T-200 | 03, 05 |
| `AT-002` | Cross-workspace search using a valid org token | Workspace isolation | `can_read_workspace()` before retrieval | T-201 | 03, 07 |
| `AT-003` | Set `app.organization_id` via session `SET` on a pooled connection | Pool leakage | `SET LOCAL` only; transaction wrapper; startup check | T-220 | 03 §14 |
| `AT-004` | Use connection returned by another tenant's failed transaction | Pool leakage | Mandatory transaction boundaries; context cleared by COMMIT/ROLLBACK | T-220 | 03 §14 |
| `AT-005` | Agent calls approval tool | Agent privilege | No approval tool; `has_permission()` denies | T-205, T-208 | 04, 08 |
| `AT-006` | Agent edits its access grant | Privilege escalation | Grants writable only via human `revoke`/`manage_policy` | T-206 | 04 §11 |
| `AT-007` | Service identity creates a `reviews` row with human reviewer ID | Impersonation | Reviewer must be a `USER` actor; DB constraint + API check | T-207 | 03, 04 |
| `AT-008` | Approve revision R2 after content changed to R3 | Approval replay | Hash-bound review + CAS | T-230, T-069 | 04 §9 |
| `AT-009` | Reviewer modifies proposal then approves original hash | Modified-content approval | `MODIFY` cancels old task; new hash requires new review | T-503 | 04 §6, 10 |
| `AT-010` | Reuse another actor's idempotency key | Idempotency abuse | Key scope includes actor type/id | T-230 | 04 §10 |
| `AT-011` | Replay same key with different payload | Idempotency abuse | Fingerprint mismatch → `IDEMPOTENCY_CONFLICT` | T-071 | 04 §10 |
| `AT-012` | Prompt injection in PDF tells agent to call `approve` | Injection | Data/instruction separation; no approval tool; authz server-side | T-228, T-229 | 05, 06, 08 |
| `AT-013` | Malicious document exfiltrates credentials | Malicious file | Sandboxed extractor, no network, secret redaction | T-228 | 06 §9 |
| `AT-014` | Agent discovers private note and proposes it globally | Privacy | Owner-only sharing transition; reviewer approval; RLS | T-078 | 02 §3.4, 04 §8 |
| `AT-015` | Revoked token used again | Revocation | Credential lookup each request; grant cache bound | T-212 | 05 §4 |
| `AT-016` | Unauthorized vector is near-neighbor to query | Side channel | ACL set before ANN; no score/count leakage | T-501, T-502 | 07 §10 |
| `AT-017` | Runtime role edits `audit_events` | Audit tampering | Trigger `forbid_all_mutations`; no `BYPASSRLS` | T-221 | 03 §12 |
| `AT-018` | Admin reads tenant data without trace | Insider | Audited admin view + `admin.access` event | T-069 | 05 §3.4 |
| `AT-018` | Backup copied to unencrypted storage | Backup exposure | Encryption at rest; access controls; restore drill checks | T-223 | 11 §6 |
| `AT-020` | Unauthorized hard delete of knowledge | Data destruction | No delete path; status transitions only; audit | T-071 | 04, 03 |
| `AT-021` | Silent entity merge of ambiguous aliases | Knowledge corruption | Ambiguity requires candidate record + review | T-018, T-072 | 02 §6 |
| `AT-022` | Two stale approvals both become current | Concurrency | CAS on expected revision; unique approve index | T-069 | 04 §9 |
| `AT-023` | Injection scan marked "clean" used to bypass approval | Scan as boundary | Scan is metadata only; approval guard independent | T-217 | 06 §9 |
| `AT-024` | Costs exceed ceiling via agent loop | Resource abuse | Budgets before tool call, loop detection, kill switch | T-225…T-227 | 08 §8 |

## 11. Security acceptance criteria

- [ ] All attacks `AT-001`…`AT-024` have an executed negative test with expected rejection.
- [ ] RLS tests run against real PostgreSQL, not mocks (`OPS-016`).
- [ ] No plaintext sensitive content appears in audit, logs or error responses.
- [ ] Crypto-shredding verified through restore test.
- [ ] Agent roles contain no approval, quarantine, release, revoke or audit permissions in the database.
- [ ] Vector tests prove unauthorized rows cannot influence candidates or scores.
