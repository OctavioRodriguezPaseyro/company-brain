# 09 — Jobs and maintenance

## 1. Separation principle

Deterministic jobs do what SQL and rules can do reliably: expiration, hash comparison, duplicate candidates, broken references, missing metadata, revision detection, retention, notification delivery.

AI-assisted jobs only **propose**: contradiction resolution, consolidation, relationship discovery, promotion suggestions, reclassification, source interpretation. No AI job may delete, approve, merge or rewrite approved knowledge.

No autonomous maintenance is required in the MVP beyond deterministic verification and duplicate/contradiction candidate detection. AI-assisted cleanup is Phase 7.

## 2. Job state machine

```mermaid
stateDiagram-v2
    [*] --> QUEUED: enqueue with idempotency key
    QUEUED --> RUNNING: worker claims with lease
    RUNNING --> SUCCEEDED: success
    RUNNING --> FAILED: retryable error, attempts remain
    RUNNING --> DEAD: max attempts exhausted or failure_class = TERMINAL
    RUNNING --> CANCELLED: cancellation requested
    FAILED --> QUEUED: retry after backoff (failure_class = TRANSIENT)
    RUNNING --> QUEUED: lease expired (recovery)
    SUCCEEDED --> [*]
    DEAD --> [*]: dead-letter review required
    CANCELLED --> [*]
```

States are stored in `jobs.status`; each attempt is an immutable `job_runs` row.

### 2.1 Job contract fields

| Field | Rule |
|---|---|
| `kind` | Closed vocabulary from the catalog below |
| `payload` | JSON with schema per kind; no secrets |
| `idempotency_key` | Unique `(organization_id, kind, idempotency_key)` |
| `run_after` | Scheduled time; backoff sets this |
| `attempts` | Incremented atomically on claim |
| `max_attempts` | Default 5; per-kind override |
| `lease_owner` | Worker ID |
| `lease_expires_at` | `now() + lease_duration` (default 10 minutes) |
| `cancelled_at` | Worker must check before side effects |
| `failure_class` | `TRANSIENT` or `TERMINAL`; terminal failures go straight to `DEAD` |
| `last_error` | Error code and safe message, no secrets |

### 2.2 Claiming (normative pseudocode)

```
BEGIN
  SET LOCAL app context (actor_type='SERVICE', actor_id=worker id, org)
  UPDATE jobs j SET
     status='RUNNING',
     attempts=j.attempts+1,
     lease_owner=$worker,
     lease_expires_at=now()+$lease
  WHERE j.job_id IN (
     SELECT job_id FROM jobs
     WHERE status IN ('QUEUED','FAILED') AND run_after <= now()
       AND attempts < max_attempts AND cancelled_at IS NULL
       AND (lease_expires_at IS NULL OR lease_expires_at < now())
     ORDER BY run_after, job_id
     FOR UPDATE SKIP LOCKED
     LIMIT $batch
  )
  RETURNING *
INSERT job_runs(attempt, lease_owner, started_at)
COMMIT
```

`FOR UPDATE SKIP LOCKED` prevents overlapping claims. Multiple workers can poll concurrently without a separate queue service.

### 2.3 Lease recovery

A deterministic `lease_reaper` job runs every minute:

- `RUNNING` rows with `lease_expires_at < now()` → enqueue a recovery attempt: if `attempts < max_attempts`, set `status='QUEUED'`, `lease_owner=NULL`, `run_after=now()`; else `DEAD`.
- Insert a `job_runs` row with outcome `LEASE_EXPIRED`.
- Emit audit `job.lease_expired`.

Workers MUST check the lease before committing side effects. A worker whose lease expired must not commit; canonical writes happen in a transaction that re-checks `lease_owner` and `lease_expires_at` (constraint via helper function).

### 2.4 Retry and dead-letter

- Retryable errors: network timeout, rate limit from external service, temporary model failure, lock contention.
- Non-retryable (`failure_class = TERMINAL`): validation error, malformed payload, authorization error, quota exhaustion. Worker sets `DEAD` immediately and emits `job.dead_letter`.
- Backoff: `min(60s, 2^attempts + jitter)`.
- `DEAD` jobs require human review in the maintenance dashboard; re-enqueue creates a **new** job with a new key.

### 2.5 Cancellation

- Cancellation sets `cancelled_at`; the worker checks before each external call and before final canonical write.
- A job already committed cannot be cancelled retroactively; its audit event stands.
- Cancellation emits `job.cancelled`.

## 3. Job catalog

| Kind | Deterministic? | Trigger | Idempotency key | Output | Approval boundary |
|---|---|---|---|---|---|
| `web_fetch` | Yes | Schedule / source registration | `fetch:<source>:<ref>` | Source revision | None; creates no knowledge |
| `document_extract` | Yes | New document revision | `extract:<source_revision>` | Passages | None; creates no knowledge |
| `candidate_extract` | No (model) | New source revision | `propose:<source_revision>:<pipeline>` | `PROPOSED` revisions | Human review via normal lifecycle |
| `validate_proposal` | Yes | New proposal | `validate:<revision>` | Check results | Routes to `PENDING_REVIEW`/`REJECTED`/`QUARANTINED` |
| `verification_run` | Yes | Policy trigger | `verify:<policy>:<revision>:<date>` | `verification_runs` row | Outcome drives evidence/knowledge status per policy |
| `duplicate_scan` | Yes | New revision | `dedupe:<revision>` | `conflicts` DUPLICATE | No merge; human reviews |
| `contradiction_scan` | Yes (rules) | New approved claim | `contradict:<claim>` | `conflicts` CONTRADICTION | No resolution; human reviews |
| `expiration_check` | Yes | Schedule | `expire:<date>` | Evidence/policy status changes | No deletion |
| `source_refresh` | Yes | Schedule | `sync:<source>:<cursor>` | Source revisions | None |
| `broken_reference_check` | Yes | Schedule | `refs:<date>` | `conflicts`/notifications | No deletion |
| `missing_metadata_check` | Yes | Schedule | `meta:<date>` | Notifications | No auto-edit |
| `notification_delivery` | Yes | Outbox row | `notify:<outbox_id>` | Delivery status | None |
| `idempotency_cleanup` | Yes | Schedule | `idem-cleanup:<date>` | Delete expired rows **and** mark `IN_PROGRESS` rows older than 5 minutes as `FAILED` | Audited; only expired rows |
| `lease_reaper` | Yes | Every minute | `lease-reaper:<minute>` | Job state recovery | None |
| `consolidation_proposal` | No (model) | Phase 7, manual trigger | `consolidate:<revision>` | Proposal only | Human approval |
| `relationship_discovery` | No (model) | Phase 7 | `relfind:<revision>` | `PROPOSED` relationship | Human approval |

## 4. Verification policies

### 4.1 Policy selection

Policies are matched most-specific-first: `(organization_id, workspace_id, knowledge_type, category)`, with `NULL` as wildcard. The first matching enabled policy applies; if none matches, default policy is `NEVER` with `UNVERIFIED` state.

### 4.2 Category examples

| Category | Trigger | Interval | Grace | Outcome |
|---|---|---|---|---|
| Company identity | `NEVER` | — | — | Preserve historically; no routine checks |
| Product pricing | `PERIODIC` | 7 days | 2 days | Fail → evidence `REQUIRES_VERIFICATION`, then `STALE` |
| Employee roles | `ON_SOURCE_CHANGE` | — | 1 day | Source change → recheck; if unsupported → `STALE` |
| Operational procedures | `PERIODIC` | 90 days | 14 days | Due → notification; fail → `STALE` |
| Historical decisions | `NEVER` | — | — | Preserve; no expiry |
| Temporary project info | `ON_EXPIRY` | — | 0 days | `valid_until` reached → flag expiry, never delete |
| External law/regulatory | `PERIODIC` | 30 days | 7 days | Owner-configurable |

Policies are manageable only by `manage_policy` permission and every change is audited.

### 4.3 Outcome mapping (recap from `02 §10.2`)

| Outcome | Evidence | Knowledge |
|---|---|---|
| `PASS` | `ACTIVE`, `verified_at` set | unchanged; `verification_state='CURRENT'` |
| `FAIL` (claim unsupported) | `REJECTED` | `STALE` after grace → human review |
| `FAIL` (source changed, claim still supported) | `ACTIVE`, verification note | unchanged |
| `INCONCLUSIVE` | `REQUIRES_VERIFICATION` | `STALE` after grace |

Expiry never deletes a record; it flags `valid_until` and notifies.

## 5. Cleanup workflow

```mermaid
flowchart TD
    A[Scheduled maintenance run] --> B[Deterministic: expiration, hashes, broken refs, duplicates, missing metadata]
    B --> C{Canonical action required?}
    C -->|Yes, non-destructive status change| D[Apply status change + audit]
    C -->|Yes, AI-assisted proposal| E[Create proposal only]
    C -->|No| F[Record run result]
    E --> G{Authorization policy allows automatic action?}
    G -->|No, default| H[Human review queue]
    G -->|Yes, narrowly scoped owner policy| I[Bounded automatic action with audit + rollback path]
    D --> J[Update verification runs + notifications]
    I --> J
    H --> J
    F --> J
```

Destructive operations (delete, unmerge, unsupersede) are not available to maintenance jobs at all. Archival is a status change with a documented rationale and an audit event; it is reversible by review.

## 6. Cost controls and kill switch

- Every model-backed job declares `maxTokens`, `maxCostUsd` and `timeoutMs` in its payload.
- Before a model call, the job reserves budget in `usage_counters`; failure releases the reservation.
- A job exceeding its cap returns `QUOTA_EXCEEDED`, marks attempt failed and emits `job.budget_exceeded`.
- Organization-level cost ceiling and global agent kill switch live in `organizations.settings`; maintenance jobs check them at claim time.
- A separate maintenance kill switch disables all non-deterministic (model) jobs while leaving deterministic verification and retrieval intact.
- Circuit breaker: 3 consecutive model failures for a connector/pipeline disables that job kind for 15 minutes and notifies administrators.

## 7. Isolation

- Jobs run with `SERVICE` actor identity, never as a user or agent.
- A job's organization is fixed in its record; the worker sets `app.organization_id` from that record, not from payload data.
- A job cannot approve, quarantine, release, revoke, erase or manage grants; `has_permission()` denies these for `SERVICE`.
- Model calls are made outside the database transaction; results are written in a short transaction with lease re-check.
- Object storage access is scoped to the organization prefix.

## 8. Maintenance acceptance criteria

- [ ] Job claiming is idempotent under concurrent workers (`T-300`).
- [ ] Expired leases are recovered without duplicate side effects (`T-301`).
- [ ] Dead-letter jobs require human re-enqueue (`T-302`).
- [ ] Overlapping jobs for the same key cannot both run (`T-303`).
- [ ] Cancellation stops before canonical commit (`T-304`).
- [ ] Full execution history retained (`T-305`).
- [ ] Kill switch halts model jobs but not lexical retrieval (`T-306`).
- [ ] Verification policies produce defined status changes (`T-307`).
- [ ] AI cleanup never deletes or rewrites approved knowledge (`T-087`).
- [ ] No Redis/BullMQ dependency in MVP (`T-315`).
