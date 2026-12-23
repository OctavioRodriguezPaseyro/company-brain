# Phase 5 status report - 2026-12-23

**Status: IN PROGRESS.** Erasure workflow, local key service and encrypt-on-write
for personal content implemented (P5-2 core, P5-3, P5-4). A real KMS and the
restore drill remain.

## 1. Executed and passed

`npx vitest run`: 34 files, 193 tests, all passing against real PostgreSQL 17.
`npm run typecheck`: clean.

| Slice | What landed | Tests |
|---|---|---|
| P5-1 Legal/policy gate | `docs/legal/ERASURE-ASSESSMENT.md`: deep self-assessment, `OQ-007` closed at design level (deployer is controller, no lawyer). Decision record with conditions. | - |
| P5-2 Key service (stub) | `src/crypto/kms.ts`: `LocalKms` (per-key KEK derived from a master key, AES-256-GCM wrapping of data keys) and a durable `destroyed_keys` registry; a destroyed key can never unwrap again. It is explicitly **not** real cryptographic erasure (documented). | `erasure.test.ts` |
| P5-3 Request workflow | `POST/GET /v1/erasure-requests`, legal hold, reject (erase permission, separation of duties) | `erasure.test.ts` |
| P5-4 Executor | `POST /v1/erasure-requests/:id/approve`: key tombstone, user `ERASED` with tombstoned identity, memberships revoked, credentials refused by authentication, audit `erasure.executed`; immutable knowledge and audit untouched | `erasure.test.ts` (5) |
| P5-2 Encrypt-on-write | Personal-scope revisions, structured content and evidence quotes are sealed with a per-record DEK wrapped by the owner's KEK; plaintext columns hold `[encrypted]`; `getKnowledge` decrypts for the owner (`contentState: SEALED`) and reports `ERASED`/`UNAVAILABLE` instead of failing. Sealed revisions cannot be revised yet (recorded limit). | `personal_content.test.ts` (4) |

## 2. Defects found and fixed

| ID | Defect | Fix |
|---|---|---|
| `P5-001` | Multi-row token revocation by an admin was silently limited by RLS to the actor's own token | Do not mutate credential rows; `authenticate_token` refuses tokens of non-ACTIVE users (migration 013) |

## 3. Remaining

- Encrypt-on-write for personal content (revisions, evidence) with wrapped DEKs; the
  read path must decrypt for the owner. This is the core of P5-2 and the main risk.
- Real KMS adapter and key inventory; the local stub cannot prove crypto-shredding.
- T-069 restore drill proving erased content cannot return; two-person key control.
- Embedding/derived-artifact erasure once Phase 7 stores vectors (RLS already scopes them).
