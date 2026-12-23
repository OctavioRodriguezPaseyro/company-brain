# Phase 4 implementation charter

**Authorization:** Granted by the project owner on 2026-12-23 ("sigue").
**Baseline:** Phase 2 + Phase 10 reviewer MVP (`b250294`).
**Plan:** `docs/governance/roadmap/phase-04-05-plan.md` (Phase 4 part).
**Phase:** 4 -- MCP server, agents, OAuth, credentials and budgets.

## 1. Scope (included)

Plan slices, in order:

1. **P4-1** Agent registry and credential lifecycle (this increment).
2. **P4-2** MCP server skeleton and read-only tools.
3. **P4-3** Budgets, rate limits, loop detection and kill switches.
4. **P4-4** MCP write tools with idempotency.
5. **P4-5** OAuth 2.1 resource-server conformance: **deferred** until `OQ-004` is
   decided by the owner. The token MVP ships instead and the MCP deviation is
   recorded in the phase report.

## 2. Explicit exclusions

Anything that approves, rejects, quarantines, releases, revokes, erases,
manages grants or reads audit history from MCP (`08 §4.1`). No billing, agent
marketplace, multi-tenant SaaS controls or production deployment.

## 3. Acceptance criteria (Phase 4 gate)

From the plan's per-slice criteria, chiefly:

- AC-4.1 A plaintext agent token is returned once and never stored (`T-214`).
- AC-4.2 Forbidden scopes (`approve:*`, `quarantine:*`, ...) are rejected with no row (`T-205`).
- AC-4.3 Credential overlap beyond 24 h is rejected (`T-215`).
- AC-4.4 A revoked or expired credential fails on the next request (`T-212`).
- AC-4.5 An agent can never approve, even with a valid credential (`T-205`).
- AC-4.6 `tools/list` contains no approval or management tool (`T-208`).
- AC-4.7 Cross-workspace ids return `NOT_FOUND`, not `FORBIDDEN` (`T-216`).
- AC-4.8 Rate and budget limits return `RATE_LIMITED` / `QUOTA_EXCEEDED` (`T-225`, `T-226`).

## 4. Change-control rules

Same as Phase 1: forward migrations with recorded reason and acceptance test;
no baseline edits; every commit maps to a slice; tests against real PostgreSQL.

## 5. Completion

The phase is complete when the plan's release gate passes and the owner receives
a report distinguishing specified, implemented, executed and passed work.
