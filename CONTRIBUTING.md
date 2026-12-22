# Contributing

Thanks for helping. This repository pairs a frozen design artifact with a Phase 1 implementation.

## Development

Prerequisites: Node.js >= 22.5 and Docker.

```sh
npm install

# disposable local PostgreSQL 17 (or: docker start cb-phase1 if it already exists)
docker run -d --name cb-phase1 -e POSTGRES_PASSWORD=phase0 -e POSTGRES_DB=company_brain \
  -p 55433:5432 postgres:17-alpine

bash scripts/prepare-test-db.sh   # migrates, bootstraps and writes tests/.env.test
npm run typecheck
npm test                          # integration tests against real PostgreSQL
```

## Ground rules

- `docs/design/` and the Phase 0.1 baseline in `validation/` are frozen. Do not edit them to make new work pass.
- Schema changes go in a **new forward migration** with a recorded reason and an acceptance test (see `docs/governance/phase1-implementation.md` §4).
- Every commit should map to a charter item or a recorded defect.
- Add tests for behavior you add. Integration tests run against real PostgreSQL, not mocks.
- Never commit credentials or `tests/.env.test`.

## Submitting changes

Open a pull request describing the defect or feature and the test evidence. By
contributing you agree that your contribution is licensed under the project license
(AGPL-3.0-or-later, see `LICENSE`). You keep the copyright of your contribution; if
commercial relicensing matters to the project, a contributor license agreement may
be requested.
