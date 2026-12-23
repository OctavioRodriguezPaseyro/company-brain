# CB-18 - Token `scopes` are informational for now

**Date:** 2026-12-23
**Status:** Documented deviation (no behavior change)
**Related:** design `08 §2.2`, design `05 §4.1`, `ADR-010`, `src/db.ts` (`hasScope`), `src/auth.ts` (`assertLiveCredential`)

## The gap

`api_tokens.scopes` and `agent_credentials.scopes` are stored, inherited on
issuance and shown in listings, but no authorization decision reads them.
`has_permission()` is the source of truth, so a token cannot currently be
narrower than its actor. `hasScope`/`requireScope`/`assertLiveCredential` are
unused.

## Why enforcement is deferred

- The design's scope model (`read:knowledge`, `propose:workspace:<id>`, ...) is
  the post-MVP OAuth contract (`ADR-010`), not the MVP permission model. The MVP
  authorizes through roles, workspace membership and grants in
  `has_permission()`.
- Agent credential scopes are a **snapshot of grants at issuance**. Grants can
  change afterwards, so enforcing the snapshot would deny newly granted
  permissions and could disagree with the live authorization decision.
- User API tokens are minted by inheriting the caller's scopes, and every
  existing user token carries `["*"]`; enforcing them today would be a no-op
  for users and a stale-deny risk for agents.
- A partial enforcement (for example MCP tools only) would give a false sense
  of a boundary while REST endpoints stayed unrestricted.

## What is true today

- `scopes` are audit/provenance metadata: visible in token and credential
  listings, never used to grant anything.
- Authorization is enforced by `has_permission()` and RLS.
- If a narrow-token contract is required later, the enforcement point is
  `Identity.scopes` (already populated by `authenticate_token`) and the
  helpers already exist. It must then be applied uniformly to REST, MCP and
  services, and agent credential scopes must be refreshed when grants change.
