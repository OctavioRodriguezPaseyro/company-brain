# Phases 8 and 10 - implementation plan

Status: planning notes, December 2026. Phase 1 is complete; no later phase is
authorized yet. References are to `docs/design/` unless stated otherwise.

## Phase 8 - Production hardening (operations)

### Goal and scope

Make a deployment operable and provable: observability, backups with PITR,
restore drills, cost controls and security gates (`11 §5-§9`, `05`,
`12-ACCEPTANCE-AND-TEST-PLAN.md`). No new product capability.

### Decided constraints

- One organization per deployment; PostgreSQL is the only runtime datastore (`11 §1`, `OQ-002`).
- RPO <= 5 min, RTO <= 4 h, retention daily 30d / weekly 12w / monthly 12m, audit >= 7y (`OQ-011`). Accepted targets, **not evidence**.
- Backups encrypted with keys distinct from application keys; admin access audited (`11 §6.1`).
- Logs never contain knowledge content, quotes, emails or credentials (`SEC-023`).
- A successful backup command is not evidence of a valid backup (`OPS-011`).

### Open decisions before implementation

| Item | Why it blocks |
|---|---|
| Managed vs self-hosted PostgreSQL, PG 16 vs 17 (`OQ-001`) | Chooses the backup tooling and WAL configuration |
| Legal jurisdiction for erasure/audit retention (`OQ-007`) | Retention and key-destruction policy |
| Deployment target (single host, Kubernetes, cloud) | Observability export and backup storage |

### External evidence

| Topic | Evidence | Applies because |
|---|---|---|
| Backup tool | pgBackRest is the common choice for self-hosted full/diff/incremental + PITR; WAL-G fits object-storage-first setups; PostgreSQL 17 also has native incremental backup via `pg_combinebackup` and requires the WAL summarizer (<https://www.jusdb.com/blog/barman-vs-pgbackrest-vs-wal-g>, <https://pg.edu.rich/en/docs/operations/backup-recovery>) | We need PITR for a single instance without external services |
| Restore proof | Only a real restore proves a backup; drills should be automated, timed against RTO and run on an isolated instance (<https://blog.oneenv.io/articles/pgbackrest-point-in-time-recovery-wal-archiving-and-restore-tests>, <https://hibug.me/postgres-pitr-wal-archiving-restore-drill>) | OPS-011 demands measured RTO and invariant verification |
| RPO bound | `archive_timeout` bounds how long a WAL segment stays unarchived; monitor `pg_stat_archiver` (<https://hibug.me/postgres-pitr-wal-archiving-restore-drill>) | RPO is a property of archiving, not of the backup schedule |
| Logs | Fastify uses pino; JSON logs with request id are built in (<https://fastify.dev/docs/latest/Reference/Logging/>) | SEC-023 requires structured, redacted logs |
| Tracing | `@fastify/otel` is the maintained Fastify instrumentation; the contrib instrumentation was removed in 2026 (<https://github.com/fastify/otel>, <https://github.com/open-telemetry/opentelemetry-js-contrib/tree/main/packages/auto-instrumentations-node>) | Avoid a dead dependency |

### Implementation slices

| # | Deliverable | Acceptance criteria | Size |
|---|---|---|---|
| 8.1 | Pino JSON logging with request id, org id, actor type, outcome, duration; redaction list | A test proves knowledge content/quote/email/token never appear in log output | S |
| 8.2 | Metrics + tracing via `@fastify/otel` and an OTel SDK setup, exporters configurable | A request produces a span with auth/transaction/retrieval children | M |
| 8.3 | pgBackRest stanza: WAL archiving, encrypted repository, retention policy | Archive works; retention matches `OQ-011`; `check` passes | M |
| 8.4 | Restore drill script: restore latest backup to a scratch instance, verify revision/review hashes, audit-chain continuity, FK integrity, RLS present, run a smoke subset | One command reports PASS and a measured RTO; failures are blocking | M |
| 8.5 | Expand PgBouncer validation: concurrent requests, rollback and exception paths, connection reuse | No context leak under 100 interleaved transactions | S |
| 8.6 | Security gates in CI: dependency audit, log-redaction test, RLS regression, migration safety checklist | CI fails on any regression | S |
| 8.7 | Cost counters and kill switches (`usage_counters`, circuit breakers) | Ceilings block further model calls when reached (`SEC-026`) | M |
| 8.8 | Runbook: on-call, restore, key compromise, incident checklist | Reviewed by the owner; drill recorded | S |

### Risks

- **Backups can resurrect erased data.** Key destruction must cover backup copies (`05 §8.2`); test this with the restore drill.
- RTO is unproven until drilled; WAL replay grows with distance from the last base backup.
- Observability must not become a data-leak channel (export only redacted fields).

### Not in Phase 8

Production deployment, multi-tenant SaaS, HA/failover, cross-region replication.

## Phase 10 - Product UX

### Goal and scope

Human surfaces over the Phase 1 API: the 16-screen inventory of `10 §2`,
starting with the reviewer-critical screens. Two personas must succeed:
a reviewer deciding on exact content/hash, and a contributor finding and
proposing knowledge.

### Decided constraints

- Status vocabulary and badge precedence are fixed (`10 §4`, `10 §10`):
  `QUARANTINED > REFUTED > REJECTED > SUPERSEDED > STALE > verification > APPROVED`.
- The reviewer sees exactly the hash and content being approved (`UX-011`).
- Stale must be distinguishable from false and superseded (`UX-018`).
- Private knowledge is visibly marked in every view; agents never read audit.
- Retrieved content is untrusted data: render as text, never as executable HTML.

### Open decisions

| Item | Options | Recommendation |
|---|---|---|
| UI stack | Server-rendered (Fastify + htmx/templates) vs SPA (React + Onyx-style) | Server-rendered first: no extra build chain, smallest self-hosted footprint |
| Human auth | Bearer token entry vs session cookie vs OAuth | Session cookie over the existing token table; OAuth stays out (`OQ-004`) |
| Hosting | same Fastify process vs separate static app | Same process (`@fastify/static`) for one-container deployment |

### External evidence

- Fastify serves static assets and templates with first-party plugins (<https://fastify.dev/docs/latest/Reference/Logging/> for the server conventions); htmx keeps the review workflow server-rendered with progressive enhancement (<https://htmx.org>).
- Comparable OSS projects (Onyx) ship a React app, but they are multi-service deployments; our differentiator is a one-container install (<https://www.onyx.app/insights/glean-alternatives>).
- WCAG 2.2 AA is the accessibility bar (<https://www.w3.org/TR/WCAG22/>).

### Implementation slices

| # | Deliverable | Acceptance criteria | Size |
|---|---|---|---|
| 10.1 | Design tokens, status badge component with precedence, empty states | The badge renders the correct state for every precedence pair; contrast AA | S |
| 10.2 | Human session auth (cookie carrying an API token; logout) | Session works; token never in URLs; CSRF protection | M |
| 10.3 | Knowledge browser + search + detail (content, hash, claims, evidence, revisions, relationships, conflicts) | Reviewer can copy the shown hash and it equals the revision hash | M |
| 10.4 | Review queue + decision flow (approve/reject/modify/quarantine/release) | Full decision set usable; errors surface field codes | L |
| 10.5 | Entity management + ambiguity resolution | Candidate aliases can be resolved; merges never silent | M |
| 10.6 | Admin: permissions, agents/tokens, usage, audit history, maintenance | Audit screen verifies the chain display | M |
| 10.7 | Accessibility and usability tests (Playwright) covering `10 §9` | All usability acceptance criteria pass in CI | M |

### Risks

- Scope creep: 16 screens is a product, not a phase; slice 10.3-10.4 is the minimum viable reviewer product.
- XSS via knowledge content - treat every stored string as untrusted.
- Front-end build complexity undermines the "one Postgres, one container" story.

## Sequencing across phases

```
Phase 1 (done) -> Phase 2 ingestion -> Phase 10 UX (reviewer MVP) -> Phase 4 MCP
              -> Phase 7 semantic search -> Phase 6 integrations -> Phase 8 hardening (before any deployment)
Phase 5 erasure is gated on legal review (OQ-007) and can run in parallel after Phase 4.
```
