# Company Brain

Trustworthy company knowledge foundation, built in phases against a frozen design artifact.

| Directory | What it is |
|---|---|
| `docs/design/` | Phase 0 design package (`00`–`15`), the canonical artifacts |
| `docs/governance/` | Owner decisions, Phase 1 charter and status reports |
| `validation/` | Phase 0.1 baseline validation suite and reports (immutable baseline) |
| `migrations/` | `node-pg-migrate` migrations. `1700000000000_initial` is the canonical schema verbatim; later migrations are forward fixes |
| `src/` | Phase 1 API (Fastify + PostgreSQL, no AI provider required) |
| `scripts/` | Migrate, bootstrap and disposable test-database tooling |
| `tests/` | Unit and integration tests mapped to the Phase 1 acceptance criteria |

**Start here:** [`docs/design/README.md`](docs/design/README.md) for the design, [`docs/governance/phase1-implementation.md`](docs/governance/phase1-implementation.md) for the Phase 1 charter and [`docs/governance/phase1-report-2026-12-22.md`](docs/governance/phase1-report-2026-12-22.md) for current status.

## Development

Local development only; no production deployment is authorized.

```sh
npm install
docker start cb-phase1          # local PostgreSQL 17 on port 55433
bash scripts/prepare-test-db.sh  # migrates, bootstraps, writes tests/.env.test
npm run typecheck
npm test                        # vitest: integration tests against real PostgreSQL
npm run dev                     # starts the API (needs DATABASE_URL)
```
