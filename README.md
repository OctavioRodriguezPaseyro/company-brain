# Company Brain

Trustworthy company knowledge foundation, built in phases against a frozen design artifact.

| Directory | What it is |
|---|---|
| `docs/design/` | Phase 0 design package (`00`–`15`), the canonical artifacts |
| `docs/governance/` | Owner decisions, Phase 1 charter and status reports |
| `docs/governance/roadmap/` | Evidence-based implementation plans for Phases 2-10 |
| `docs/strategy/` | Problem statement and competitive landscape |
| `docs/legal/` | Erasure/crypto-shredding self-assessment (not legal advice) |
| `docs/performance/` | Measured baseline and optimizations |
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
# disposable local PostgreSQL 17 on port 55433 (or: docker start cb-phase1)
docker run -d --name cb-phase1 -e POSTGRES_PASSWORD=phase0 -e POSTGRES_DB=company_brain \
  -p 55433:5432 pgvector/pgvector:pg17
bash scripts/prepare-test-db.sh  # migrates, bootstraps, writes tests/.env.test
npm run typecheck
npm test                        # vitest: integration tests against real PostgreSQL
npm run dev                     # starts the API (needs DATABASE_URL)
npm run worker                  # background jobs (needs DATABASE_URL, COMPANY_BRAIN_ORG_ID)
npm run bench                   # latency benchmark on a seeded 5k-item corpus
```

The reviewer web UI is at `http://localhost:3000/ui`; sign in with an API token
(`npm run bootstrap` prints one with `BOOTSTRAP_PRINT_TOKEN=1`, or writes it to
`BOOTSTRAP_TOKEN_FILE`; tokens are also issued via `POST /v1/tokens`).

Or run the whole stack (API + PostgreSQL) in Docker:

```sh
docker compose up --build       # API on http://localhost:3000
```

The first start prints an owner API token in the API container logs.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). The design package and the Phase 0.1 baseline are frozen; changes go through forward migrations with tests.

## Security

See [SECURITY.md](SECURITY.md) for reporting vulnerabilities privately.

## License

[AGPL-3.0-or-later](LICENSE). Commercial licensing exceptions can be arranged with the copyright holder.
