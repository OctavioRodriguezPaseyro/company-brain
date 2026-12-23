# Operations runbook

Phase 1-2, local/self-hosted only. No production deployment is authorized yet.
Commands run from the repository root.

## 1. Local environment

```sh
docker start cb-phase1            # PostgreSQL 17 on port 55433 (or docker run, see README)
bash scripts/prepare-test-db.sh   # rebuild the disposable DB: migrations, roles, bootstrap, fixtures
npm run typecheck && npm test     # 126+ integration tests against real PostgreSQL
npm run dev                      # API on :3000 (needs DATABASE_URL)
npm run worker                   # background jobs (needs DATABASE_URL, COMPANY_BRAIN_ORG_ID)
```

`tests/.env.test` is generated and git-ignored. It contains live test tokens: never commit or paste it.

Tracing is optional: set `OTEL_EXPORTER_OTLP_ENDPOINT` (and optionally `OTEL_SERVICE_NAME`) for the API or worker to export spans (auth, database transaction, MCP tool calls). Without it, tracing is a no-op.

## 2. Container deployment

```sh
docker compose up --build
```

The API container migrates, provisions the runtime role and bootstraps the organization. On the
first start it writes the owner token to `/tmp/company-brain-owner-token` (mode 0600) instead of
the container log; read it with `docker compose exec api cat /tmp/company-brain-owner-token` and
store it. Bootstrap is idempotent: restarts do not mint another token. The server listens on :3000.

## 3. Health checks

| Check | Command | Healthy |
|---|---|---|
| API | `curl -s localhost:3000/health` | `{"status":"ok","phase":1}` |
| Database | `docker exec cb-phase1 pg_isready -U postgres` | accepting connections |
| Audit chain | integration test `ac11_audit.test.ts` | unbroken chain |
| Queue | `SELECT status, count(*) FROM jobs GROUP BY 1;` | few `QUEUED`, no growing `RUNNING` |
| Leases | `SELECT count(*) FROM jobs WHERE status='RUNNING' AND lease_expires_at < now();` | 0 (worker reaps every 30 s) |

## 4. Common failures

| Symptom | Cause | Action |
|---|---|---|
| `401 UNAUTHENTICATED` | missing/expired/revoked token | issue a new token (`POST /v1/tokens`) and rotate the old one |
| `403 FORBIDDEN` | role lacks permission | check `/v1/workspace-context` and the RBAC matrix (design 04 §11) |
| `409 STALE_REVISION` | someone reviewed against an older revision | re-read the item, review the current revision |
| `409 IDEMPOTENCY_CONFLICT` | same Idempotency-Key, different payload | use a new key for a new request |
| `500` with `INTERNAL_ERROR` | server-side error | check API logs for `[company-brain] unhandled error` (details are never sent to clients) |
| Job stuck `RUNNING` | worker crashed | the reaper returns it to `QUEUED` after the lease expires (60 s) |
| Job `FAILED` | retries exhausted | inspect `last_error`, `job_runs.outcome`, fix the cause, enqueue again |

## 5. Data and safety

- The audit log is append-only and hash-chained; it cannot be edited or deleted, even by the owner.
- Knowledge is never deleted on a source change: evidence becomes `REQUIRES_VERIFICATION` (design 06 §8).
- Reviews are immutable. A wrong decision is corrected by a new decision on a new revision.
- Logs are redacted (`src/ingestion/scan.ts`); never log request bodies or source content.
- Backups and PITR are Phase 8 work (`docs/governance/roadmap/phase-08-10-plan.md`); the Phase 0.1
  backup/restore gate covers the disposable validation database only.

## 6. Resetting

The database is disposable:

```sh
bash scripts/prepare-test-db.sh   # drops and rebuilds company_brain_test
docker compose down -v           # removes the deployment volume (all data!)
```
