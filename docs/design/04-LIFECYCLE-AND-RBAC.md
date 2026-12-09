# 04 — Lifecycle and RBAC

## 1. Six separate state machines

One overloaded status field cannot express "proposal not yet checked", "approved content whose evidence expired", "review assigned to a person" and "source no longer reachable" at the same time. The following machines are independent but interact through defined hooks.

| Machine | Stored in | Values |
|---|---|---|
| Revision / proposal lifecycle | `knowledge_revisions.status` | `PROPOSED`, `VALIDATING`, `PENDING_REVIEW`, `APPROVED`, `REJECTED`, `QUARANTINED`, `SUPERSEDED` |
| Knowledge item lifecycle | `knowledge_items.status` | `PROPOSED`, `PENDING_REVIEW`, `APPROVED`, `STALE`, `SUPERSEDED`, `REJECTED`, `QUARANTINED` |
| Evidence lifecycle | `knowledge_evidence.status` | `ACTIVE`, `REQUIRES_VERIFICATION`, `SUPERSEDED`, `REJECTED` |
| Verification lifecycle | `knowledge_revisions.verification_state` | `UNVERIFIED`, `DUE`, `CURRENT`, `FAILED` |
| Review task lifecycle | `review_tasks.status` | `CREATED`, `ASSIGNED`, `IN_PROGRESS`, `DECIDED`, `CANCELLED` |
| Source lifecycle | `sources.status` / `source_revisions.status` | `ACTIVE`, `DISCONTINUED`, `DELETED_AT_SOURCE`; `CURRENT`, `SUPERSEDED`, `FAILED` |

Entity status (`ACTIVE`, `AMBIGUOUS`, `MERGED`, `SPLIT`, `ARCHIVED`) is defined in `02 §5`; job status in `09 §3`.

## 2. Revision / proposal lifecycle

```mermaid
stateDiagram-v2
    [*] --> PROPOSED: ingest / agent propose / human create
    PROPOSED --> VALIDATING: validation job claims
    VALIDATING --> PENDING_REVIEW: checks pass
    VALIDATING --> REJECTED: checks fail
    VALIDATING --> QUARANTINED: injection or integrity signal
    PENDING_REVIEW --> APPROVED: reviewer APPROVE (bound to hash)
    PENDING_REVIEW --> REJECTED: reviewer REJECT
    PENDING_REVIEW --> QUARANTINED: reviewer SECURITY_ADMIN QUARANTINE
    PENDING_REVIEW --> REJECTED: reviewer MODIFY (old revision)
    PENDING_REVIEW --> PROPOSED: MODIFY creates a new revision
    QUARANTINED --> PENDING_REVIEW: security release with evidence
    QUARANTINED --> REJECTED: security review rejects
    APPROVED --> SUPERSEDED: newer revision becomes current
    REJECTED --> [*]: terminal; resubmission creates new revision
    SUPERSEDED --> [*]: terminal
```

### 2.1 State contracts

| State | Meaning | Entry conditions | Permitted exits | Actor | Required evidence | Side effects | Audit event | Failure behavior |
|---|---|---|---|---|---|---|---|---|
| `PROPOSED` | Content received, not yet validated | Valid `organization_id`, workspace, type, author; content hash computed | `VALIDATING` | `SYSTEM` job runner | None to enter | `review_task` not created yet | `proposal.created` | Validation failure leaves revision here with error in job record |
| `VALIDATING` | Deterministic checks running | Job claimed with lease | `PENDING_REVIEW`, `REJECTED`, `QUARANTINED` | `SYSTEM` | Evidence row required for `FACT`/`DECISION`/`PLAYBOOK` before exiting to review | Check results in job record; entity resolution recorded | `validation.started`, `validation.completed` | Lease expiry returns job to `QUEUED`; no state corruption |
| `PENDING_REVIEW` | Awaiting attributable decision | All checks pass; evidence guard satisfied | `APPROVED`, `REJECTED`, `QUARANTINED`, `PROPOSED` (after MODIFY) | Reviewer role | Evidence must be `ACTIVE` | `review_task` created and notification emitted | `review_task.created` | Missing reviewer → stays queued; escalation after `due_at` |
| `APPROVED` | Content is approved and immutable | Applicable review with exact hash + CAS success | `SUPERSEDED` | Reviewer via `approve_revision()` | Applicable review | `current_revision_id` updated, old revision `SUPERSEDED`, `superseded_at` set in the same transaction | `revision.approved`, `revision.superseded` | CAS conflict → `STALE_REVISION`, no state change |
| `REJECTED` | Explicitly refused | Review decision `REJECT` or failed validation | terminal | — | Rejection rationale required | Notification to submitter | `revision.rejected` | Resubmission creates a new revision; rejection preserved |
| `QUARANTINED` | Security/integrity concern | Injection signal, malicious file, integrity anomaly | `PENDING_REVIEW` (release) or `REJECTED` | `SECURITY_ADMIN` role (org `ADMIN`/`OWNER` with explicit permission) | Security review note + evidence that concern is resolved | Removed from all retrieval; `review_task` of type security | `revision.quarantined`, `revision.released` | Unresolved after 30 days → escalation notification; never auto-approved |
| `SUPERSEDED` | Replaced by a newer approved revision | New revision became current | terminal | — | — | Retained for bitemporal queries | `revision.superseded` | — |

There is no state without an exit or explicit terminal semantics.

## 3. Knowledge item lifecycle

```mermaid
stateDiagram-v2
    [*] --> PROPOSED: first revision created
    PROPOSED --> PENDING_REVIEW: revision enters review
    PENDING_REVIEW --> APPROVED: revision approved + CAS
    APPROVED --> STALE: verification policy fails / evidence requires verification past grace
    STALE --> APPROVED: reverification passes
    STALE --> PENDING_REVIEW: corrective revision submitted
    APPROVED --> SUPERSEDED: replacement item approved
    STALE --> SUPERSEDED: replacement item approved
    APPROVED --> REJECTED: authorized retraction
    STALE --> REJECTED: authorized retraction
    APPROVED --> QUARANTINED: security action
    QUARANTINED --> APPROVED: security release reverifies
    REJECTED --> PROPOSED: resubmission creates new item
    SUPERSEDED --> [*]: terminal
```

Key rule: `STALE` does **not** clear `current_revision_id`. The last approved revision remains retrievable and labelled stale. This prevents a verification failure from erasing working knowledge.

| State | Meaning | Entry | Exits | Actor | Side effects |
|---|---|---|---|---|---|
| `PROPOSED` | No approved revision yet | First revision created | `PENDING_REVIEW`, `REJECTED`, `QUARANTINED` | System/reviewer | Hidden from normal retrieval |
| `PENDING_REVIEW` | Review in progress | Revision enters review | `APPROVED`, `REJECTED`, `QUARANTINED` | Reviewer | Hidden from normal retrieval unless explicitly requested |
| `APPROVED` | Normal retrieval | CAS on revision approval | `STALE`, `SUPERSEDED`, `REJECTED`, `QUARANTINED` | Reviewer/verification/security | Searchable with provenance |
| `STALE` | Evidence needs reverification; content unchanged | Verification `FAIL`/`INCONCLUSIVE` past grace | `APPROVED`, `PENDING_REVIEW`, `SUPERSEDED`, `REJECTED` | Verification system, curator, reviewer | Searchable with explicit stale flag; ranking down-weighted |
| `SUPERSEDED` | Replaced by another item | New item approved with `supersedes_id` | terminal | Reviewer | Excluded from default retrieval; historically queryable |
| `REJECTED` | Refused or retracted | Review `REJECT` | `PROPOSED` (new item) | Reviewer | Excluded from retrieval |
| `QUARANTINED` | Security hold | Security action | `APPROVED` (after release + reverification), `REJECTED` | `SECURITY_ADMIN` | Excluded from retrieval; visible only to security and org admins |

## 4. Evidence lifecycle

```mermaid
stateDiagram-v2
    [*] --> ACTIVE: extraction / human attachment / import
    ACTIVE --> REQUIRES_VERIFICATION: source revision changed or policy due
    REQUIRES_VERIFICATION --> ACTIVE: verification PASS
    REQUIRES_VERIFICATION --> REJECTED: verification FAIL
    ACTIVE --> SUPERSEDED: replacement evidence attached
    REJECTED --> SUPERSEDED: replacement evidence attached
    SUPERSEDED --> [*]: retained permanently
```

- Evidence is never deleted. A replacement is a new row; the old row is `SUPERSEDED` with `superseded_by`.
- `REQUIRES_VERIFICATION` does not change the revision hash.
- A knowledge item becomes `STALE` only when the applicable policy determines that no `ACTIVE` evidence adequately supports the claim (see `09 §4`).

## 5. Verification lifecycle

```mermaid
stateDiagram-v2
    [*] --> UNVERIFIED: revision recorded
    UNVERIFIED --> DUE: policy trigger fires
    DUE --> CURRENT: run outcome PASS
    DUE --> FAILED: run outcome FAIL
    FAILED --> DUE: corrective revision or re-run
    CURRENT --> DUE: interval elapsed / source changed
    FAILED --> CURRENT: source restored and PASS
```

`verification_runs` are immutable records. Every run stores the revision hash and the hashes of the evidence snapshot it checked, so a run cannot be replayed against different content.

## 6. Review task lifecycle

```mermaid
stateDiagram-v2
    [*] --> CREATED: proposal / entity merge / erasure request
    CREATED --> ASSIGNED: assignee set
    ASSIGNED --> IN_PROGRESS: reviewer opens task
    IN_PROGRESS --> DECIDED: review record written
    IN_PROGRESS --> ASSIGNED: returned to queue
    CREATED --> CANCELLED: proposal withdrawn
    ASSIGNED --> CANCELLED: proposal withdrawn
    DECIDED --> [*]
    CANCELLED --> [*]
```

- `review_tasks.status = DECIDED` must reference an immutable `reviews.review_id`.
- A task's `content_hash` is the exact hash displayed to the reviewer. If the proposal content changes, the old task is `CANCELLED` and a new task is created; this prevents "approve what you saw, get something else".
- Escalation after `due_at` emits a notification; it does not auto-decide.

## 7. Source lifecycle

```mermaid
stateDiagram-v2
    [*] --> ACTIVE: connector registered
    ACTIVE --> ACTIVE: new source revision fetched
    ACTIVE --> DISCONTINUED: connector paused / source no longer syncing
    ACTIVE --> DELETED_AT_SOURCE: origin reports deletion
    DISCONTINUED --> ACTIVE: connector resumed
    DELETED_AT_SOURCE --> ACTIVE: source reappears (new revision)
```

- Source revisions are `CURRENT` or `SUPERSEDED`; a failed fetch produces `FAILED` and does not replace the current revision.
- A deleted source never deletes its revisions or evidence.

## 8. Interaction rules (mandatory resolutions)

| Case | Rule |
|---|---|
| **Who can quarantine** | Users with org role `ADMIN`/`OWNER` or workspace role `WORKSPACE_ADMIN` **and** permission `quarantine`. Security actions by `SERVICE` identities are prohibited. |
| **Who can release** | Different actor with permission `release`; default role `ADMIN`/`OWNER`. Reviewer who quarantined cannot release the same target. |
| **Evidence required to release** | Written security rationale, the original signal ID, a re-run of validation checks on the unchanged hash, and a review record of decision `RELEASE`. |
| **Rejected proposal resubmission** | Always creates a **new** revision (same item) or new item when the prior item is `REJECTED`. Prior rejection and rationale remain queryable. |
| **Supporting evidence changes** | Evidence → `REQUIRES_VERIFICATION`. Knowledge unchanged until policy evaluation. |
| **Source disappears** | Source → `DELETED_AT_SOURCE`; revisions and evidence retained; policy trigger may mark evidence `REQUIRES_VERIFICATION`. Knowledge is not auto-rejected. |
| **Two revisions compete for approval** | CAS on `expected_revision_id` — exactly one approval succeeds; the other returns `STALE_REVISION`. No overwrite. |
| **Previously approved claim contradicted** | `conflicts` record kind `CONTRADICTION`; both claims stay approved; ranking surfaces the conflict; human resolution creates a new revision or a `CONTRADICTS` relationship. Never silent merge. |
| **Source changed** | Not falsity. Evidence verification first, then policy-based staleness. |
| **Private note discovered by an agent** | Cannot be proposed into shared scope by the agent; only the personal workspace owner may initiate sharing. |
| **Claim explicitly refuted** | A reviewed `REFUTED` outcome is distinct from `REJECTED` (refused proposal), `STALE` (needs reverification) and `FAILED` (verification run outcome). It is stored as a `reviews` decision on the revision plus a `DENY` claim or a `CONTRADICTS` relation; UX label is "Refuted". |
| **Reviewer modifies proposal** | `MODIFY` decision; old revision `REJECTED`; new revision with new hash; new review task; no approval carries over. |

## 9. Approval binding and concurrency

### 9.1 Applicability rule

An approval is applicable only if all of these match current state:

```
review.target_type            = target.type
review.target_id              = target.id
review.revision_id            = revision.revision_id     (when applicable)
review.content_hash           = revision.content_hash
review.hash_algorithm         = revision.hash_algorithm
review.canonicalization_version = revision.canonicalization_version
review.decision               = 'APPROVE'
review.reviewer_id is a user with 'approve' permission at decision time
```

A mismatch in any field makes the approval inapplicable. No automatic rehash or re-binding is permitted.

### 9.2 Compare-and-swap contract

`approve_revision(knowledge_id, revision_id, expected_current_revision_id, review_id, review_task_id, target_type)` executes as one transaction. The immutable `reviews` row MUST be created first by `create_approval_review(task_id, expected_current_revision_id, comment)` which inserts `reviewer_id` and all hash fields server-side and returns `review_id`; the same helper is used for REJECT/QUARANTINE decisions.

```
BEGIN
  SET LOCAL context...
  SELECT ... FROM knowledge_items WHERE knowledge_id = $1 FOR UPDATE
  r = SELECT revision WHERE revision_id = $2
  IF r.knowledge_id != $1 OR r.status <> 'PENDING_REVIEW' THEN fail STALE_REVISION
  IF current_actor_type() IN ('AGENT','SERVICE','SYSTEM') THEN fail FORBIDDEN (agents never approve)
  IF current_revision_id IS DISTINCT FROM expected_current_revision_id THEN fail STALE_REVISION
  review = SELECT review WHERE review_id = $4
  assert review applicable per §9.1
  assert actor is USER and reviewer_id = actor
  assert actor <> revision.created_by_id
         OR self_approval_allowed(org_id) is true
  assert has_permission('approve', workspace_id)
  IF current_revision_id IS NOT NULL:
      UPDATE knowledge_revisions SET status='SUPERSEDED',
          superseded_at=now() WHERE revision_id=current_revision_id
  UPDATE knowledge_revisions SET status='APPROVED' WHERE revision_id=$2
  UPDATE knowledge_items SET current_revision_id=$2, status='APPROVED',
      authority=r.authority, updated_at=now() WHERE knowledge_id=$1
  SET LOCAL app.approval_helper = 'on'
  UPDATE review_tasks SET status='DECIDED', review_id=$4
   WHERE target_type=$target_type AND target_id=$target_id
     AND revision_id=$2 AND content_hash=r.content_hash
  INSERT audit_events(action='revision.approved', before_hash, after_hash)
COMMIT
```

On any failure: `ROLLBACK`; no partial state; error mapped per `08 §9`.

### 9.3 Examples

**Successful concurrent approval (same item, one proposal):**

| Step | Reviewer A | Reviewer B | Result |
|---|---|---|---|
| 1 | Reads item with `expected_current_revision_id = R1` | Reads item with `expected = R1` | Both see `R2` pending |
| 2 | Approves `R2` | — | A succeeds; `R1` → `SUPERSEDED`, `R2` → `APPROVED` |
| 3 | — | Approves `R2` with stale `expected = R1` | `STALE_REVISION`; B's review record remains but is inapplicable; audit records rejected attempt |

**Rejected operation:**

| Scenario | Outcome |
|---|---|
| Reviewer displays revision `R2`, another writer edits content before approval (new `R3`) | `R2` status becomes `REJECTED`; task for `R2` `CANCELLED`; approving `R2` returns `CONFLICT` |
| Reviewer attempts to approve their own agent's proposal | `FORBIDDEN`; audit `approval.self_denied` |
| Approval replayed with same `review_id` after content changed | `CONFLICT`; no state change |
| Two idempotent approval calls with same key | First succeeds; second replays stored response |

### 9.4 Supersession semantics

- Supersession of a **revision** happens inside an item when a newer revision is approved.
- Supersession of an **item** happens when a new knowledge item is approved with `supersedes_id` pointing to the old item and a `SUPERSEDES` relationship.
- Both are audited. Neither deletes history.
- `supersedes_id` is immutable once set.

## 10. Idempotency contract

| Aspect | Rule |
|---|---|
| Scope | `(organization_id, actor_type, actor_id, idem_key)` |
| Key format | Client-generated UUIDv7; required for all proposal and approval operations |
| Fingerprint | SHA-256 of JCS (RFC 8785) canonical JSON of exactly `{operation, target, content_hash, payload}`; nulls included, arrays order-preserving. For proposals, `proposal_key := idempotencyKey` (UUID), satisfying `03 §8` uniqueness. |
| Same key + same fingerprint | Replay stored response with original status; no new side effects |
| Same key + different fingerprint | `IDEMPOTENCY_CONFLICT` (409), no side effects |
| Concurrent same key | Transaction-level unique constraint; loser waits for winner, then replays or conflicts |
| In-progress crash | Row remains `IN_PROGRESS`; `idempotency_cleanup` marks it `FAILED` after 5 minutes and emits audit; retry with same key allowed. Replay returns stored `response_json` **and** `response_status` (`03 §9`). |
| Retention | 7 days after `created_at`; cleanup job delete is auditable and only on `idempotency_keys` |
| Replay semantics | Return the original response body and status code; do not recompute authorisation-dependent content |

Nested operations (proposal + evidence + entity resolution) share one idempotency key and one transaction.

## 11. RBAC matrix

Permissions (rows) × roles (columns). `✓` = allowed in the role's scope; `—` = denied; `S` = allowed only with separation-of-duties check.

| Permission | OWNER | ADMIN | CURATOR | REVIEWER | CONTRIBUTOR | MEMBER | AGENT | SERVICE | SYSTEM |
|---|---|---|---|---|---|---|---|---|---|
| `read` (own scope) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `search` (own scope) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `create` | ✓ | ✓ | ✓ | — | ✓ | — | ✓ (proposal only) | — | ✓ |
| `propose` | ✓ | ✓ | ✓ | ✓ | ✓ | — | ✓ | ✓ | ✓ |
| `review` | ✓ | ✓ | ✓ | ✓ | ✓ | — | — | — | — |
| `approve` | S | S | S | S | — | — | — | — | — |
| `quarantine` | ✓ | ✓ | — | — | — | — | — | — | — |
| `release` | S | S | — | — | — | — | — | — | — |
| `curate` (entities, aliases) | ✓ | ✓ | ✓ | — | — | — | — | — | — |
| `manage_policy` | ✓ | ✓ | — | — | — | — | — | — | — |
| `manage_integration` | ✓ | ✓ | — | — | — | — | — | — | — |
| `revoke` | ✓ | ✓ | — | — | — | — | — | — | — |
| `audit` | ✓ | ✓ | — | — | — | — | — | — | ✓ |
| `export` | ✓ | ✓ | ✓ | ✓ | — | — | — | — | ✓ |
| `erase` | ✓ | ✓ | — | — | — | — | — | — | — |
| `delete` (hard delete of derived/non-canonical objects) | ✓ | ✓ | — | — | — | — | — | — | — |

Scope rules:

- Organization role applies to `GLOBAL` workspaces and all `PROJECT` workspaces unless a workspace role is more restrictive.
- Workspace role applies only to that workspace and may grant `approve` within it.
- `PERSONAL` workspaces grant all permissions on their content to their owner, **except** `approve` for content the owner submitted (separation of duties default) and `share` (which requires a non-owner reviewer).
- Agents receive only permissions in `access_grants`, which can never include `approve`, `quarantine`, `release`, `revoke`, `erase`, `delete`, `audit` or `manage_policy`.
- `SERVICE` job identities may create proposals and run verification, but never approve.
- `SYSTEM` is reserved for transactional hooks and is never a client identity.

## 12. Transition authorization table

| Transition | Minimum permission | Additional guard |
|---|---|---|
| `PROPOSED → VALIDATING` | `SYSTEM` | Job lease held |
| `VALIDATING → PENDING_REVIEW` | `SYSTEM` | All deterministic checks pass |
| `VALIDATING → REJECTED` | `SYSTEM` | Failed check recorded |
| `VALIDATING → QUARANTINED` | `SYSTEM` | Injection/integrity signal recorded; not the only authorization boundary |
| `PENDING_REVIEW → APPROVED` | `approve` in workspace | Applicable review, CAS, separation of duties, evidence guard |
| `PENDING_REVIEW → REJECTED` | `approve` or `review` | Rationale recorded |
| `PENDING_REVIEW → QUARANTINED` | `quarantine` | Security rationale |
| `QUARANTINED → PENDING_REVIEW` | `release` | Different actor, revalidation PASS |
| `APPROVED → STALE` | `SYSTEM` verification | Policy outcome |
| `STALE → APPROVED` | `SYSTEM` verification | PASS on unchanged hash |
| `APPROVED/STALE → SUPERSEDED` | `approve` | New item/revision approved |
| Any → `REJECTED` (retraction) | `approve` | Rationale |
| Private → `SHARING_PROPOSED` | Owner only, permission `propose` | `owner_user_id = current_actor_id()`; agent identity denied |
| `SHARING_PROPOSED → APPROVED_SHARED` | `approve` | Reviewer is not owner; new item in target workspace |

## 13. Separation of duties

Default policy: **the human submitter MAY NOT approve their own proposal.** This includes the owner of a personal workspace. Exceptions require an explicit organization setting plus `OWNER` role and are recorded as `OQ-005`; the default is deny, and the design is complete without the exception.

Additional rules:

- An agent can never approve any proposal, including its own.
- A quarantining actor cannot release the same target.
- A merge proposer cannot approve that merge.
- A service identity cannot impersonate a human reviewer in any context (`reviews.reviewer_id` must reference a `users` row with a human actor context).
- Self-approval attempts emit audit events (`approval.self_denied`).

## 14. Failure behavior summary

| Failure | Behavior |
|---|---|
| Validation job crashes | Lease expires; job returns to `QUEUED`; revision unchanged |
| Extraction provider times out | Revision remains `PROPOSED`; existing approved knowledge unaffected |
| Approval transaction crashes | Rollback; no partial `current_revision_id` change |
| Notification delivery fails | Outbox event retained; review state unaffected |
| Reviewer opens a task whose hash changed | Task `CANCELLED`; new task presented; no stale approval possible |
| Quarantine release checks fail | Remains `QUARANTINED`; audit records failure |
| Duplicate approval request | Unique index prevents duplicate `APPROVE` rows; replay or conflict |

## 15. Audit event catalog

`proposal.created`, `validation.started`, `validation.completed`, `review_task.created`, `review_task.assigned`, `review_task.cancelled`, `revision.approved`, `revision.rejected`, `revision.quarantined`, `revision.released`, `revision.superseded`, `item.stale`, `item.reverified`, `item.superseded`, `approval.self_denied`, `approval.stale_conflict`, `entity.alias_resolved`, `entity.ambiguous`, `entity.merge_approved`, `entity.split_approved`, `evidence.status_changed`, `verification.completed`, `conflict.created`, `conflict.resolved`, `sharing.proposed`, `sharing.approved`, `sharing.revoked`, `credential.revoked`, `erasure.executed`, `admin.access`.

Every event carries actor type/id, on-behalf-of context, target, before/after hashes, request ID and the chained event hash (`03 §12`).

Additional required events: `job.lease_expired`, `job.cancelled`, `job.budget_exceeded`, `agent.circuit_open`, `source.status_changed`, `verification.requested`, `proposal.update_created`, `relationship.proposed`, `review_task.in_progress`, `review_task.decided`, `approval.self_denied`, `approval.stale_conflict`, `audit.export`.
