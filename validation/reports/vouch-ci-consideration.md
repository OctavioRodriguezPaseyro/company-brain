# Vouch as a future CI change-assurance layer — non-blocking consideration

**Status:** Consideration only. Not a Phase 0 requirement, not a prerequisite for implementation, not a runtime dependency.

## 1. Boundaries (as corrected by the owner)

- Company Brain remains a completely separate project: its own repository, runtime, database, CI, tests and release lifecycle.
- Vouch must not become a runtime dependency of Company Brain.
- Company Brain must have its own executable PostgreSQL integration, security and acceptance tests. Vouch does not replace them.
- Vouch may be evaluated as an **independent CI change-assurance layer** — a gate over changes to critical invariants, not a monitor of the running system.
- Vouch is not modified as part of this work, and no shared runtime dependencies are introduced.

## 2. What Vouch could add beyond ordinary CI

From its public design, Vouch provides: human-owned claims and task scope, language-agnostic checks, calibration that requires a check to fail on bad fixtures, a fail-closed gate, evidence bundles bound to exact bytes, scope and diff budgets, evidence freshness, optional Ed25519 signing, and a red-team suite.

These are assurance properties that ordinary CI typically lacks:

| Property | Ordinary CI | Potential Vouch contribution |
|---|---|---|
| Human-owned invariant definition | Tests live in the same repo the agent can edit | Claims/scope protected by CODEOWNERS; a change cannot silently weaken the theorem |
| Check honesty | A tautological check passes | Calibration requires good fixture pass + bad fixture fail |
| Exact-content binding | Test results may be stale relative to the diff | Evidence bundle bound to exact claim/policy/check bytes |
| Fail-closed behaviour | Missing check often means green | Gate fails closed on blockers, stale evidence, scope violations |
| Residual decisions | Implicit | Generated review page states what a human still decides |

**Important limit:** Vouch cannot prove a database property unless a real check actually executes against real PostgreSQL and produces evidence. Its presence in CI is not proof of isolation, immutability or approval binding. The Phase 0 tests remain authoritative.

## 3. Evaluation questions for a future feasibility pass

1. Can a Vouch check execute the Phase 0 integration test suite in a disposable PostgreSQL container and emit evidence bound to the exact schema/fixture/test bytes?
2. Can the critical invariants be expressed as human-owned claims that an agent cannot rewrite while implementing a feature?
3. Can calibration fixtures be built that make each check demonstrably fail on a known-bad schema or policy change (not merely pass on the current one)?
4. Does the gate detect deletion, weakening or downgrade of the invariant claims themselves?
5. Can signed bundles be verified in CI without creating a runtime dependency or a second source of truth?
6. What is the added review burden, and is it justified by defects that ordinary CI would miss?

Vouch should only be adopted if the answers to 1–4 are yes and the answer to 6 is acceptable. This is an evidence-based decision, not dogfooding.

## 4. Candidate high-value invariants for that evaluation

A deliberately small set — these are the ones where a silent regression would be expensive and where calibration has clear bad cases:

| ID | Invariant | Bad fixture for calibration | Check idea |
|---|---|---|---|
| `VCI-1` | An approval is applicable only to the exact `(revision_id, content_hash, algorithm, canon version)` it reviewed | Approval replayed after content change; modified proposal approved on original hash | Assert `approval_applicable()` false and CAS returns `CONFLICT` |
| `VCI-2` | Tenant/workspace isolation is enforced on every tenant table | One new table missing `ENABLE`/`FORCE` RLS; cross-org query succeeds | Assert all tenant tables have RLS; cross-org and personal-workspace queries return zero rows |
| `VCI-3` | Approved revisions are immutable and `current_revision_id` changes only via CAS | Direct `UPDATE` of revision content or approved pointer succeeds; two approvals both succeed | Assert triggers reject mutation; two CAS attempts yield exactly one success |
| `VCI-4` | Audit events are append-only and hash-chained | Silent `UPDATE`/`DELETE`; broken `prev_hash` chain | Assert trigger rejection and chain verification over the fixture |

Deferred candidates: agent self-approval denial and forbidden grant permissions; verification-policy outcome mapping. They can be added if the first four prove the model adds value.

## 5. Decision gate

No decision is made now. After Phase 0 passes, a separate feasibility evaluation MAY:

- run Vouch against the four candidates above;
- compare detected regressions with ordinary CI on the same mutations;
- record the evidence and the reviewer burden;
- then recommend adoption, limited adoption, or rejection.

Until that evaluation, Vouch remains an optional external CI tool with no coupling to Company Brain.
