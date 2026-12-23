# Phase 4 status report - 2026-12-23

**Charter:** `phase4-implementation.md`.
**Status: IN PROGRESS.** P4-1, P4-2 and P4-3 implemented; P4-4 is implemented except
`request_verification`; P4-5 (OAuth) is deferred pending the owner decision `OQ-004`.

## 1. Executed and passed

`npx vitest run`: 30 files, 168 tests, all passing against real PostgreSQL 17.
`npm run typecheck`: clean.

| Slice | What landed | Tests |
|---|---|---|
| P4-1 Agent registry and credentials | `/v1/agents` registry, credential issuance/rotation/revocation, effective access, forbidden-scope rejection, 24h overlap check, hash-at-rest; migration 010 extends `authenticate_token` to `agent_credentials` and adds the missing `agents` INSERT policy | `agents.test.ts` (8) |
| P4-2 MCP server, read tools | `POST /mcp` JSON-RPC: `initialize` (pinned protocol `2026-07-28`, bootstrap instructions), notifications, `tools/list`, `tools/call`; the six read tools (`search_knowledge`, `get_knowledge`, `get_related`, `get_source`, `get_workspace_context`, `check_freshness`); per-call audit event; errors as `isError` content with safe codes | `mcp.test.ts` (10) |
| P4-3 Limits, circuits, kill switches | `usage_counters` reservation per minute/day, `RATE_LIMITED` with retry hint, `QUOTA_EXCEEDED`, five-identical-call circuit with committed `agent.circuit_open` audit, per-agent concurrency cap 4, organization kill switch and suspended-agent rejection | `mcp_write.test.ts` (5) |
| P4-4 MCP write tools | `propose_knowledge` (idempotent), `propose_update` (CAS corrective revision), `propose_relationship`, `report_conflict` (payload-hash dedupe) | `mcp_write.test.ts` (4) |

## 2. Defects found and fixed

| ID | Defect | Fix |
|---|---|---|
| `P4-001` | `authenticate_token` only read `api_tokens`, so agent credentials could never authenticate | Migration 010 unions `agent_credentials` (active agent, unexpired, unrevoked) |
| `P4-002` | No INSERT path for `agents`: the new row is invisible to `can_read_agent()` in its own WITH CHECK | Migration 010 adds a scoped INSERT policy |
| `P4-003` | `redactForLog` truncated text, so it could not be reused to redact tool output | Split `redactSecrets` (no truncation) from `redactForLog` |
| `P4-004` | Agents could neither read their own reported conflicts (dedupe) nor their own tool audit events (loop detection) under RLS | Migration 011 adds actor-scoped SELECT policies; the conflict insert policy admits agents with `propose` |

## 3. Deviations

- **MCP authorization (P4-5, OAuth 2.1):** deferred until `OQ-004`; the server accepts the project's opaque bearer tokens, which is the token MVP the plan allows. Recorded for the final Phase 4 report.
- `agent_credentials.key_id` is a generated placeholder until the Phase 5 KMS integration exists (the column references an external key store).
- `get_workspace_context` requires `workspaceId` in this MVP because tokens are not workspace-bound.

## 4. Remaining

- `request_verification` tool: **done** (2026-12-23) together with a
  deterministic verification engine (`src/services/verification.ts`): evidence
  quotes are re-checked verbatim against source bytes; FAIL marks the item
  STALE without clearing its approved revision; the worker executes
  `verify_revision` jobs.
- P4-5 (OAuth 2.1) once `OQ-004` is decided.
- Budget counters are reserved per tool call; org-level cost counters and
  escalation notifications are not implemented yet.
