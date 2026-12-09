# Phase 1 — Authorization package

**Status:** OPEN. No implementation is authorized by this document.
**Purpose:** Settle the six owner decisions that must be made before Phase 1 work, and record them against the frozen Phase 0.1 baseline.

## 1. Baseline (preserved, immutable)

| Item | Value |
|---|---|
| Validation commit | `bb2e25c32ee659accbc530572480a6f7c074cc80` |
| Report commit | `1770af17373d66f96c038117ecbb4eac9f66792f` |
| Validation report | `validation/reports/phase0.1-report.md` |
| Original Phase 0 report | `validation/reports/phase0-report.md` |
| Gate log | `validation/reports/phase0.1-run.log` |
| Canonical schema | `docs/design/03-POSTGRESQL-SCHEMA.md` (SHA-256 `5a5905532898af210f8e5583092e0b5bb6501372314f5633`) |
| Regenerated schema | `validation/sql/schema.sql` (SHA-256 `54dc76fe559781cca7d824d25b80a330f1f6f8436b89afa9ec786bf06d922ff5`) |
| Fixture | `validation/fixtures/company.sql`, `validation/fixtures/constants.json` |

All future changes MUST be traceable against this baseline. Do not edit the baseline artifacts to make a later change appear validated.

## 2. Accepted qualifications (carried forward, not reopened)

1. **P0-011 is accepted, not fixed.** RLS enforces the designed identity model; it does not protect against a compromised application runtime that can forge `app.actor_id`. The API authentication boundary must be implemented and tested as part of Phase 1.
2. **PgBouncer test is a permanent regression gate.** Twenty interleaved transactions were a useful first check, not exhaustive proof. Expand later to concurrent requests, connection reuse, rollback and exceptional paths.
3. **Precise security claims.** Crypto-shredding is structurally feasible with a local stub; real KMS destruction is not demonstrated. Audit is tamper-evident against application-level actors, not database administrators or infrastructure administrators. These distinctions must survive into product documentation.

## 3. Decision register

| ID | Decision | Needed before | Options | Recommendation | Owner decision | Status |
|---|---|---|---|---|---|---|
| `OQ-014` | Migration tooling | Phase 1 | `node-pg-migrate`; `graphile-migrate`; hand-rolled SQL runner | `node-pg-migrate` — SQL-first, checksummed, TS-native, fits canonical DDL | **2026-12-09:** `node-pg-migrate`. Condition: migration checksums committed with each change; `app_migrate` role only. | CLOSED |
| `OQ-007` | Crypto-shredding legal & architectural posture | Erasure implementation (Phase 5) | Accept design with legal-review gate; defer erasure; retention-only replacement | Accept engineering design; require legal review before erasure release | **2026-12-09:** accept design with legal gate. Condition: legal/jurisdiction review MUST complete before Phase 5 erasure is released; local stub is not proof of real KMS destruction. | CLOSED (gate pending at Phase 5) |
| `OQ-002` | Deployment model | Deployment architecture | One org per deployment; multi-tenant SaaS; both (single first) | One org per deployment for MVP | **2026-12-09:** one organization per deployment for MVP. Multi-tenant remains a later, separately authorized decision. | CLOSED |
| `OQ-011` | RPO/RTO and backup retention | Production hardening (Phase 8) | Accept proposed; tighter; relaxed MVP values | RPO ≤5 min, RTO ≤4 h; daily 30d / weekly 12w / monthly 12m; audit ≥7y | **2026-12-09:** accept proposed targets. Condition: targets are unproven until PITR and restore-encryption drills execute in Phase 8. | CLOSED (targets, not evidence) |
| `OQ-012` | Agent budgets | Phase 4 | Accept defaults; lower; defer to Phase 4 | 120 req/min, 200k tokens/day, USD 5/agent/day, USD 100/org/day | **2026-12-09:** defer numeric values to Phase 4. Condition: limits MUST be set and tested before any agent tool is exposed. | DEFERRED — conditional |
| `OQ-013` | Revocation time bound | External agent access | Accept ≤60 s cached; immediate everywhere; 5 min | Immediate for DB-stored tokens, ≤60 s for cached grants | **2026-12-09:** accept ≤60 s bound. Condition: bound must be measured by a test before external agent access. | CLOSED |

Each decision, once made, must be recorded in the Owner decision column with the date, the chosen option and any conditions. A decision that changes a Phase 0.1 acceptance criterion requires a new validation run against the baseline fixture.

## 4. Explicitly not in this package

- No Phase 1 scope redesign, no schema redesign without a concrete defect.
- No Redis, external vector database, graph database or integration connectors.
- No Vouch dependency or CI integration decision.
- No KMS or PITR test claimed as passed.
- No production deployment.
- No implementation authorization — that requires a separate, explicit owner decision after these entries are closed.

## 5. Completion gate for this package

- [x] All six Owner decision cells filled (five closed, `OQ-012` deferred with an explicit Phase 4 condition).
- [ ] Each decision's phase dependency recorded.
- [ ] Any criterion-affecting decision revalidated against the baseline fixture.
- [ ] Separate written authorization for Phase 1 implementation obtained. **NOT GRANTED.**

## 6. Record of owner decisions (2026-12-09)

- `OQ-014`: node-pg-migrate.
- `OQ-007`: crypto-shredding design accepted; legal review gates the erasure release.
- `OQ-002`: one organization per deployment for MVP.
- `OQ-011`: proposed RPO/RTO and retention targets accepted; evidence still required in Phase 8.
- `OQ-012`: numeric budgets deferred to Phase 4, before any agent tool is exposed.
- `OQ-013`: ≤60 s cached-grant revocation bound accepted; must be measured by test.

No implementation authorization was granted with these decisions.
