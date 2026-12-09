# 11 — Infrastructure and operations

## 1. Stack decision

| Layer | Choice | Rationale | Alternatives rejected |
|---|---|---|---|
| Language | TypeScript / Node.js 22+ | Matches owner toolchain observed in the inspected `vouch` repository; typed domain invariants | Plain JS (weak guarantees for many invariants) |
| Canonical store | PostgreSQL 16+ | Relational complexity, transactions, RLS, FTS, bitemporal queries | D1/SQLite (insufficient RLS, concurrency and cross-entity querying) |
| Lexical search | PostgreSQL FTS + `pg_trgm` | Zero extra infrastructure; sufficient for MVP | External search service (premature) |
| Semantic search | pgvector, Phase 7 only | Same DB, ACL filtering in one query | Separate vector DB (leak risk, dual source of truth) |
| Job queue | `jobs` table + `FOR UPDATE SKIP LOCKED` | No Redis before demonstrated need | BullMQ/Redis (operational cost without justification) |
| API | REST/HTTPS + MCP Streamable HTTP | Model-provider independent; standard remote MCP transport | Proprietary agent SDK bindings |
| Object storage | Only when a real consumer requires it | MVP keeps raw bytes referenced/inline; no projection sync | R2/S3 sync from day one (dual source of truth) |
| Model access | Provider adapter with structured JSON output | Canonical repo works with zero providers | Provider SDK embedded in core |
| Testing | Vitest + real PostgreSQL (containerized) | RLS/transaction/bitemporal behavior cannot be mocked | Mock-only tests |
| Formatting | Prettier; ESLint optional | Owner convention | — |
| Migration tool | `node-pg-migrate` (SQL-first) | No ORM in the inspected repo; explicit DDL fits `03-POSTGRESQL-SCHEMA.md`; TS-native, checksummed migrations | ORM migrations (hide RLS/triggers), hand-rolled runner (error prone) |

Migration tool choice is a recommendation pending owner confirmation (`OQ-014`). The design itself is tool-independent: every migration must be explicit SQL with a checksum and a reviewed rollback.

## 2. Deployment model

- **Recommended MVP:** one deployment (and one PostgreSQL cluster) per organization. Simplifies isolation, backups, compliance and cost attribution.
- Multi-tenant deployment is supported by the schema but requires additional operational controls: per-tenant connection context verification, noisy-neighbour limits, tenant-level backup/restore test and explicit approval (`OQ-002`).
- No hypothetical personal-brain or infrastructure product is built. The domain model is reusable but the application is company-brain only.

## 3. Model-provider abstraction

```typescript
interface ExtractionProvider {
  readonly id: string;
  extract(input: ExtractionInput, schema: CandidateSchema): Promise<ExtractionResult>;
  embed?(texts: string[]): Promise<number[][]>;   // Phase 7
}

interface ExtractionInput {
  passages: NormalizedPassage[];
  workspaceContext: { id: string; name: string };
  pipelineVersion: string;
  instructions: string;      // fixed, non-executable-data framing
}
```

Rules:

- Providers return JSON validated against `06 §5`; invalid output is discarded, never partially applied.
- Provider identity is stored as extraction metadata, not as an authorization principal.
- No provider call occurs inside a canonical write transaction.
- With all providers unavailable: ingestion of model-based candidates stops, but retrieval, manual entry, approval, verification (deterministic), audit and jobs continue (`OPS-015`).
- Provider timeouts bounded; circuit breaker per provider (`09 §6`).

## 4. Derived artifacts and projections

- MVP derived artifacts: FTS tsvectors (computed in DB views), idempotency response cache, notification outbox.
- No Markdown files, R2 uploads or snapshot exports in MVP (`OPS-018`).
- If projections are added later, they follow transactional outbox: commit canonical record + outbox event in one transaction, render asynchronously, record projection version, retry without losing the canonical update. A projection is never consulted as truth.
- Every derived artifact is reconstructible from canonical revisions (`INT-025`).

## 5. Migration safety

### 5.1 Process

1. Migrations are SQL files with monotonic version, checksum and explicit `up`/`down` (down may be documented manual steps for destructive changes).
2. Expand-and-contract: add nullable columns/indexes first, backfill, deploy compatible code, then enforce constraints in a later migration.
3. Every migration touching RLS, triggers, ownership or `audit_events` requires a second reviewer and a restore drill in staging.
4. Schema and application version compatibility: application N must work with schema N and N−1 during rolling deploys.
5. Long-running operations (index builds, backfills) use `CREATE INDEX CONCURRENTLY` (outside transactions) and chunked backfills with progress records in `jobs`.
6. Rollbacks that would lose data are prohibited; roll forward with a compensating migration.
7. Migrations run as `app_migrate`, never `app_runtime` (`SEC-008`).
8. Migration history is recorded in a checksummed table and audited as `migration.applied`.

### 5.2 Production safety checklist

- [ ] Backup taken immediately before migration.
- [ ] Restore drill performed for schema-affecting migrations.
- [ ] `EXPLAIN` checked for new queries/indexes against a representative dataset.
- [ ] RLS policy regression tests pass against real PostgreSQL.
- [ ] Rollback path documented and tested where non-destructive.
- [ ] Application compatibility window verified.

## 6. Backup, recovery and PITR

### 6.1 Strategy

- PostgreSQL WAL archiving enabled; base backups on a schedule; continuous WAL shipment.
- Backups encrypted at rest with keys distinct from application keys; access via `app_admin` role and audited.
- Retention: daily backups 30 days, weekly 12 weeks, monthly 12 months; WAL retained for the PITR window. Owner confirmation required (`OQ-011`).
- RPO target ≤ 5 minutes; RTO target ≤ 4 hours (`NFR-004`, `NFR-005`). These are design targets, not guarantees.
- Backups contain canonical knowledge, revisions, evidence, reviews, permissions, jobs and audit events. Derived artifacts are excluded because they are reconstructible.
- Key material for crypto-shredding: destroying a user key also destroys its backup copies so restores cannot resurrect erased personal data (`05 §8.2`).

### 6.2 Restore procedure (documented, drilled)

1. Provision an isolated PostgreSQL instance with no network exposure to production.
2. Restore base backup and replay WAL to the chosen point in time.
3. Verify checksums: revision hashes, review hashes, audit chain continuity, foreign-key integrity.
4. Verify canonical invariants: every approved revision has an applicable review; every factual revision has evidence; RLS policies present.
5. Verify permissions: organization/workspace memberships and agent grants restored.
6. Run a sample of acceptance tests (`12`) against the restored instance.
7. Only then consider the backup valid.

A successful backup command is not evidence of a valid backup (`OPS-011`).

### 6.3 Restore drill frequency

Monthly and after every schema-affecting migration or major configuration change. Results recorded in the maintenance dashboard. Missed drills are a blocking operational defect.

## 7. Observability

- Structured JSON logs with `requestId`, `organizationId`, actor type (never name/email), action, outcome, duration and error code.
- No plaintext knowledge content, evidence quotes, personal notes, credentials or raw emails in logs (`SEC-023`).
- Metrics: request rates by tool/error, job states and ages, lease expiries, verification outcomes, conflict counts, budget counters, DB connections, pool context assertions.
- Traces: per-request span covering auth, transaction, retrieval stages and model calls.
- Alerts: `DEAD` jobs, lease reaper spikes, circuit opens, kill switch activation, audit chain verification failures, backup drill misses, RLS regression test failures.
- Admin access emits `admin.access` audit events.

## 8. Cost controls

- Per-agent and per-organization request/token/cost counters in `usage_counters` (`03 §5`).
- Model-backed tools and jobs reserve budget before execution.
- Default ceilings: USD 5/day/agent and USD 100/day/org (`NFR-011`); owner configurable.
- Circuit breakers and kill switches described in `08 §8` and `09 §6`.
- Usage and cost reporting screen (`10 §8`).
- No autonomous maintenance model calls in MVP; therefore no unbounded background spend.

## 9. Operational acceptance criteria

- [ ] Stack contains no Redis, BullMQ, external vector DB or graph DB in MVP (`OPS-017`).
- [ ] No Markdown/projection sync in MVP (`OPS-018`).
- [ ] Real PostgreSQL integration tests cover RLS, concurrency, transactions and bitemporality (`OPS-016`).
- [ ] Migration safety checklist completed for each migration (`OPS-009`).
- [ ] Restore drill passed with knowledge, history, evidence and permissions verified (`OPS-011`).
- [ ] Canonical retrieval works with all AI providers unavailable (`OPS-015`).
- [ ] Logs and audit contain no sensitive plaintext (`SEC-023`).
- [ ] Cost ceilings block further model calls when reached (`SEC-026`).

## 12. Connection-pooler validation requirement (P0-011 / Phase 0.1)

If PgBouncer or any transaction pooler is used, `SET LOCAL` isolation MUST be verified against that exact topology before deployment. Session-level `SET` is prohibited. The validation suite includes an interleaved multi-tenant transaction test through a transaction-pooled connection (`validation/tests/06-pgbouncer-isolation.sql`); it is a deployment gate, not a documentation claim.
