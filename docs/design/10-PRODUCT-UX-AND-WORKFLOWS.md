# 10 — Product UX and workflows

## 1. Navigation model

```
Organization
├── Overview (health, counts, pending reviews)
├── Knowledge (browser, search, detail)
├── Review queue
├── Conflicts
├── Sources
├── Entities
├── Agents
├── People & permissions
├── Verification policies
├── Audit history
├── Maintenance & health
└── Usage & cost
```

Role-based visibility: `MEMBER` sees Overview, Knowledge, Search and their personal workspace; `CONTRIBUTOR` also sees Sources (read) and can create proposals; `REVIEWER` sees Review queue and Conflicts; `CURATOR` sees Entities; `ADMIN`/`OWNER` sees all screens. Personal workspace is a distinct top-level area with a visible "Private" marker at all times.

## 2. Screen inventory

| # | Screen | Permission | Key elements | Actions | Empty state |
|---|---|---|---|---|---|
| 1 | Organization setup | `OWNER` | Name, slug, default authority, reviewer assignment, verification defaults | Create org, invite first reviewer | Guided setup checklist |
| 2 | Workspace management | `ADMIN` | Kind, visibility, owner, parent, membership summary | Create, archive, change visibility, assign roles | "Create your first project workspace" |
| 3 | Knowledge browser | `read` | Filters: type, workspace, status, authority, entity, date; list with status chips | Open detail, propose update | "No approved knowledge yet — add a manual entry" |
| 4 | Search | `search` | Query, filters, as-of date, result cards with evidence snippet and status | Refine, open detail, cite link | Suggest related entities and workspaces the user can read |
| 5 | Knowledge detail | `read` | Current content, claims table, evidence panel, revision timeline, relationships, conflicts, verification state | Propose update, request verification, report conflict | Show proposal if no approved revision |
| 6 | Source management | `manage_integration` (edit) / `read` (view) | Source health, revision history, last fetch, failure reason, authority | Pause, resume, refetch, set authority | "Connect a website or upload a document" |
| 7 | Agent management | `revoke` | Agent list, owner, scopes, quotas, status, last used, credentials | Issue/rotate/revoke credential, suspend, set quotas | "Register an agent to connect an AI client" |
| 8 | Permissions | `ADMIN` | People table, org role, workspace roles, grants, deactivation | Grant, revoke, deactivate | Invite prompt |
| 9 | Review queue | `review` | Tabs: assigned / unassigned / security / entity ops; priority, due, age, workspace, type | Assign, open, approve, reject, modify, quarantine | "Queue clear" with last-cleared time |
| 10 | Conflict resolution | `review` | Open conflicts by kind, involved claims/revisions, rule evidence | Resolve with relation, supersede, dismiss with rationale | "No open conflicts" |
| 11 | Audit history | `audit` | Filter by actor, action, target, time, request ID; chained hash display | Export filtered view | — |
| 12 | Integration settings | `manage_integration` | Connector config, credential ref (never secret), rate limits, sync state | Connect, pause, disconnect | Connector catalog |
| 13 | Maintenance & health | `ADMIN` | Job states, failures, dead letter, lease ages, policy due counts, kill switches | Re-enqueue, cancel, toggle kill switch | "No jobs running" |
| 14 | Usage & cost | `audit` | Per-agent/org requests, tokens, cost, quota burn, circuit events | Set limits, export | — |
| 15 | Entity management | `curator` | Entity list, aliases, status, candidates, merge/split history | Resolve ambiguity, merge, split, archive | "No unresolved aliases" |
| 16 | Erasure requests | `erase` | Request, subject, scope, legal hold, approval, key destruction status | Approve, reject, execute | — |

## 3. Key user journeys

### 3.1 Administrator: first setup

1. Create organization; system assigns `OWNER`.
2. Invite at least one reviewer — required before agent write tools can be enabled (gate in `00 §1.1`).
3. Create `GLOBAL` workspace and one `PROJECT` workspace.
4. Set default verification policies.
5. Register first source (website or document upload).
6. Confirm a review task appears for the extracted proposal.
7. Approve; verify the item is searchable with evidence.

Failure path: if no reviewer exists, setup shows a blocking banner and MCP write scopes cannot be issued.

### 3.2 Contributor: manual knowledge

1. Open Knowledge → New entry.
2. Choose type (`FACT`/`NOTE`/`PLAYBOOK`/`DECISION`).
3. Enter title, content, optional structured claims and evidence.
4. Submit → `PROPOSED`; review task created.
5. Receive in-app notification when reviewed.
6. If rejected, read rationale and resubmit as a new proposal.

### 3.3 Reviewer: exact-content review

1. Open assigned task from queue.
2. Screen shows **four columns**: current approved revision, proposed revision, previous revision (when applicable), supporting evidence with source revision and locator.
3. Header displays `contentHash`, algorithm, canonicalization version and a "what changed" summary (claims, entities, text).
4. Conflict panel shows deterministic contradictions and duplicate candidates.
5. Authority, verification state, confidence and source authority are displayed with distinct labels.
6. Reviewer decides:
   - **Approve** → CAS with displayed `expectedCurrentRevisionId`; if stale, show `STALE_REVISION` and reload.
   - **Reject** → rationale required.
   - **Modify** → edit content; old task cancelled; new revision gets new hash and a new task. The reviewer who modifies cannot then approve the original hash.
   - **Quarantine** → security rationale and signal ID required.
7. All decisions emit audit events.

### 3.4 Agent developer: connect and propose

1. Administrator registers agent and issues scoped token; plaintext shown once.
2. Agent connects over MCP Streamable HTTP and calls `get_workspace_context`.
3. Agent searches, reads evidence, and calls `propose_knowledge` with an idempotency key.
4. Response `202 REVIEW_REQUIRED` with proposal IDs.
5. Human reviews. Agent can query status via `get_knowledge` but cannot approve.
6. Denied proposals show `FORBIDDEN`/`VALIDATION_ERROR` with field codes; agent must not retry with a new key.

### 3.5 Employee: find current policy

1. Search "enterprise refund policy".
2. Result cards show a lifecycle badge (`APPROVED` or `STALE`; `SUPERSEDED` only in history view) and a separate verification badge (`CURRENT`, `DUE`, `FAILED`, `UNVERIFIED`). Conflicted and expired results carry explicit warning badges.
3. Open detail: read content, evidence with source revision and page, verification date, related decision, conflicts.
4. If `STALE`, banner says "Evidence needs reverification — last verified 90 days ago"; it is still readable but clearly labelled.
5. If a conflict exists, both claims are shown side by side with "Conflict unresolved".

### 3.6 Administrator: revoke access

1. Open People or Agent management.
2. Revoke credential or deactivate user.
3. System revokes grants and owned agent credentials in one transaction.
4. Status shows effective immediately for tokens and within 60s for cached grants.
5. Audit event `credential.revoked` with actor and reason.

### 3.7 Administrator: failed synchronization

1. Maintenance dashboard shows integration `ERROR` / job `FAILED` for the affected source.
2. Admin reads `jobs.failure_class` and a redacted `last_error` code; secrets are excluded by `05 §4.3`.
3. Fix connector config; re-enqueue with a new key.
4. Previous source revision remains current until the new fetch succeeds.
5. Knowledge unaffected; evidence verification may be queued.

## 4. Status vocabulary (must be consistent everywhere)

| Label | Meaning | UI treatment | Agent-visible field |
|---|---|---|---|
| `APPROVED` | Human-approved, current | Green "Approved" | `status: APPROVED` |
| `STALE` | Last approved content whose evidence needs reverification | Amber "Needs verification" | `status: STALE` |
| `SUPERSEDED` | Replaced by newer item/revision | Grey "Historical" | `status: SUPERSEDED` |
| `PROPOSED` | Awaiting validation/review | Blue "Proposal" | hidden from normal search |
| `REJECTED` | Explicitly refused | Red "Rejected" with rationale | hidden |
| `QUARANTINED` | Security hold | Red lock icon | hidden |
| `UNVERIFIED` | No successful verification run yet | Neutral badge | `verification.state` |
| `CURRENT` | Verification passed | Green check | `verification.state` |
| `DUE` | Verification due | Amber clock | `verification.state` |
| `FAILED` | Verification failed | Red warning | `verification.state` |
| `REFUTED` | Reviewed as false by an authorized decision | Dark red "Refuted" | review decision / `DENY` claim |

`STALE` must never be presented as "false". Copy guideline: "Evidence needs reverification" rather than "Incorrect".

## 5. Notifications

| Event | Recipients | Priority | Channel (MVP) |
|---|---|---|---|
| New proposal assigned | Assignee | Normal | In-app |
| New unassigned proposal | Reviewers in workspace | Normal | In-app |
| Conflict detected | Curators/reviewers | High | In-app |
| Evidence expiring within grace | Owner/curator | Normal | In-app |
| Source sync failure | Integration owner | High | In-app |
| Suspicious proposal / quarantine | `ADMIN`/`OWNER` | Critical | In-app |
| Security release required | `ADMIN`/`OWNER` | Critical | In-app |
| Verification failed | Workspace curator | Normal | In-app |
| Agent budget/quota breach | Agent owner and org admins | High | In-app |
| Dead-letter job | `ADMIN` | High | In-app |
| Erasure request | `erase` role holders | High | In-app |

- In-app only in MVP; `outbox_events` allows later email/webhook delivery without changing workflows.
- Preferences: per-user event-type toggles and digest frequency. Critical security events cannot be muted.
- Assignment: manual or round-robin within reviewers of a workspace. Priority: critical > high > normal; older items rise.
- Escalation: after `due_at`, notify workspace admin; after 2× `due_at`, notify org admin. Escalation never auto-approves.

## 6. Conflict resolution workflow

1. Open conflict: kind, involved claims/revisions, rule that triggered it, detection method and timestamp.
2. Compare the two claims with their evidence and validity intervals.
3. Options:
   - **Supersede**: approve a new revision with corrected content and `SUPERSEDES` relation.
   - **Distinguish**: add scope/qualifier differences via a new revision, resolving the apparent conflict.
   - **Dismiss**: record rationale; requires `approve` permission.
4. Resolution creates an audit event and sets `conflicts.status = RESOLVED`; the conflict history remains.
5. Duplicate conflicts may be consolidated only through a reviewed new item, never by deleting the originals.

## 7. Audit interface

- Filter by actor, actor type, action, target, time range, request ID.
- Each row shows before/after hashes and `event_hash` with a "verify chain" action that recomputes the chain from the first event.
- Export produces a JSON/CSV of filtered events, itself audited as `audit.export`.
- No plaintext content is shown; only IDs and hashes.

## 8. Agent and cost interface

- Agent list shows status, owner, scopes, last used, request/token/cost usage against limits.
- Actions: rotate, revoke, suspend, adjust quotas, reset circuit breaker.
- Circuit-open and kill-switch states are visually prominent.
- Cost view shows per-agent and per-org totals and top consumers.

## 9. Usability acceptance criteria

- [ ] A reviewer can see exactly which hash and content they approve (`UX-011`).
- [ ] Stale is distinguishable from false and from superseded (`UX-018`).
- [ ] Private knowledge is visibly marked as private in every view (`FR-045` context).
- [ ] An agent developer can diagnose a denied proposal from field codes (`UX-006`).
- [ ] An administrator can revoke access and see the effective bound (`UX-007`).
- [ ] A failed sync does not leave the user unsure whether knowledge changed (`OPS-019`).
- [ ] Conflict resolution never silently merges claims (`INT-014`).

## 10. Badge precedence

When multiple states apply, render in this order: `QUARANTINED` → `REFUTED` → `REJECTED` → `SUPERSEDED` → `STALE` → verification failure → verification due → `APPROVED`. Lifecycle and verification badges are independent and never merged into a single enum.
