# Phase 0.1 — Canonicalization validation report

**Validation commit:** `bb2e25c32ee659accbc530572480a6f7c074cc80`
**Environment:** disposable Docker container `cb-phase0`, PostgreSQL 17.12, plus PgBouncer 1.24.1 in transaction-pool mode.
**Result:** **ALL GATES PASSED.** The canonical design artifact, not a separately corrected copy, produces the passing run.
**Original Phase 0 report:** preserved unchanged at `phase0-report.md` (SHA-256 `857b1535ca2719a38c3623ff51495cf25af78861fd3a88ad8a3b7063b4cbc1a1`).

## Exit criteria

| Required | Evidence |
|---|---|
| Apply eight mechanical SQL corrections to authoritative docs | `docs/design/03-POSTGRESQL-SCHEMA.md §18` correction map; inline `-- P0-00x` markers |
| Map each correction to its finding ID | `03 §18` table |
| Eliminate manual differences between documented schema and validation SQL | Regeneration check: extracted canonical SQL is byte-identical to `validation/sql/schema.sql` |
| Regenerate executable schema from canonical artifact | `python` extraction of all ```sql blocks from `03` |
| Rerun all 17 gates | `reports/phase0.1-run.log` — G1…G17 PASS |
| Add PgBouncer transaction-pooling test | `tests/06-pgbouncer-isolation.sh` — 20 interleaved tenant transactions PASS |
| Resolve or accept P0-011 | `docs/design/05 §3.6` — explicitly accepted boundary; API derives identity from credentials |
| Publish report with exact commit and artifact hashes | This document |

## Correction status

| Finding | Status |
|---|---|
| `P0-001`…`P0-010` | CORRECTED in canonical artifact and covered by the regenerated schema |
| `P0-011` | ACCEPTED as threat-model boundary (`05 §3.6`); not claimed as a DB guarantee |
| `P0-012` | Validation-helper bugs fixed during Phase 0; no design impact |

## Gate results (from `phase0.1-run.log`)

- Load: schema, setup, helpers, fixture — PASS
- G1–G4 structural/RLS/injection — PASS
- G5–G6 owner access / forged SYSTEM denial — PASS
- G7–G10 approval binding, CAS, agent denial, idempotency — PASS
- G11–G14 entity resolution, bitemporal, evidence invalidation, crypto-shredding structure — PASS
- G15–G16 job leases, audit integrity — PASS
- G17 dump/restore — PASS
- PgBouncer: 20 interleaved transactions across two organizations, zero leakage — PASS

## Artifact hashes (SHA-256, at validation commit)

| Artifact | SHA-256 |
|---|---|
| `README.md` | `6965cc9e6b26b90767cc188ee5a61661e75ae10def5874928245180171923498` |
| `docs/design/03-POSTGRESQL-SCHEMA.md` | `5a5905532898af210f8e5583092e0b5bb6501372314f4464b5a82b51741f5633` |
| `docs/design/05-SECURITY-AND-PRIVACY.md` | `e474b671acc9fa5093f0e76075783f060379d07f0d3e76dc9b362909b9f30b57` |
| `docs/design/15-OPEN-QUESTIONS-AND-RISKS.md` | `b4f12c031cba9619f0b008070ce6be5e991be82730e4db1d39b64ff759139a0c` |
| `validation/sql/schema.sql` | `54dc76fe559781cca7d824d25b80a330f1f6f8436b89afa9ec786bf06d922ff5` |
| `validation/sql/90-validation-setup.sql` | `84abcfd138af3a4d224eaf264df52f04d5a0a19e9aad0b9017888214fc8fb5ed` |
| `validation/sql/91-validation-helpers.sql` | `930a2cc62c48eb0f57ded45ffca19753059f02adaf6969bb22b2d78ace5d07e0` |
| `validation/fixtures/company.sql` | `9cb83b376d7823aebd4bb44073c02a1bcff04bc630e1a684ee072d8aee41929e` |
| `validation/fixtures/constants.json` | `930c311103978fb6839cc215f84af21b7eeb86f8c5a518f84cf85aa91c23c37d` |
| `validation/tests/01-structure-and-rls.sql` | `e70511e7b6f049f4c2ef7d2f364bcda621a39b4df1216c9940c190cebd5e61d7` |
| `validation/tests/02-approval-and-idempotency.sql` | `f9b36deaf1f0240da4fb229a85500af8f47cc0097b6968fbb520b4ed5cfa3656` |
| `validation/tests/03-entity-bitemporal-evidence-erasure.sql` | `7aef3e5c71d1b3872d7258158b898c64e879f69cc259f81f602731b77a0a3ead` |
| `validation/tests/04-jobs-and-audit.sql` | `d5d512e9423b93e7367d189d32b1bfef73fe1b8e1e534d3062ae14f76a29cfa8` |
| `validation/tests/05-backup-restore.sql` | `c163d3f73c2642558d97e55df8cfdacabe827a662f46283c6f7e1ede86056be5` |
| `validation/tests/06-pool-context.sql` | `f54523e35e1b2f851445ea1894c3cb94e49b8ae1d66ddaad8090de9d78f7dac7` |
| `validation/tests/06-pgbouncer-isolation.sh` | `f9ad8e9bb229f9f3c66e63c2d9b49a8786012fc0e5922c12ca2c2cf5c24fdee3` |
| `validation/scripts/run.sh` | `90c70ef38ddf027ab1455c729c4db43a0f6da5e5d83b2cf579de19fe9484c660` |
| `validation/reports/findings.md` | `5cd47194c9b76689f97865a49a2f8437575d493a0625398642fe206c357559a7` |
| `validation/reports/phase0.1-run.log` | `29376228c8ff8592b84fc2a2be68fcc0aedf6905234aa968a3e137eacedae7ed` |

## Remaining limitations

- Crypto-shredding is structurally tested with a local destroyable-key stub; real KMS destruction is Phase 8.
- Restore is full dump/restore, not PITR or encrypted-backup verification.
- Audit is tamper-evident against application-level actors only, not DB owners or infrastructure administrators.
- Vouch feasibility evaluation remains separate and unstarted; no integration was performed.

## Decision state

| Activity | Decision |
|---|---|
| Phase 0.1 canonicalization | PASSED |
| Full application implementation (Phase 1) | NO-GO |
| Production deployment | NO-GO |
| Vouch integration | NOT STARTED, non-blocking |
