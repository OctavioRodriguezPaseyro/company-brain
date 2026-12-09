# 15 — Open questions, risks and review ledger

## 1. Recorded assumptions (from environment inspection)

| ID | Assumption | Source | Consequence if false |
|---|---|---|---|
| A1 | PostgreSQL 16+ is available | Not verifiable from repository | Schema choices (RLS, trigram, generated identity) need revision |
| A2 | Object storage exists but is not needed for MVP | Not verifiable | Raw byte locator design may need an inline fallback |
| A3 | AI provider access is optional | Product requirement | None; design works without providers |
| A4 | One deployment per organization is acceptable | Not verifiable | Multi-tenant operational controls must be added (`OQ-002`) |
| A5 | At least two humans can review | Required for default separation of duties | Self-approval exception becomes necessary (`OQ-005`) |
| A6 | No jurisdiction-specific legal advice obtained | Stated by design | Erasure/retention design is engineering-level only (`OQ-007`) |
| A7 | Owner toolchain is Node/TypeScript | Observed in inspected `vouch` repository | Language decision may be revisited |

## 2. Open questions requiring owner decisions

| ID | Question | Options | Recommendation | Blocking? |
|---|---|---|---|---|
| `OQ-001` | PostgreSQL provisioning and version | Managed service vs self-hosted; PG 16 vs 17 | Managed PG 16+ with WAL archiving | No |
| `OQ-002` | Deployment model | One org per deployment vs multi-tenant SaaS | One org per deployment for MVP | No — ADR-018 |
| `OQ-003` | Object storage availability and first projection consumer | Available now / later / never | Defer all projections until a consumer exists | No |
| `OQ-004` | OAuth before MVP | Signed scoped tokens (default) vs full OAuth | Keep OAuth out of MVP | No — ADR-010 |
| `OQ-005` | Human self-approval exception | Always prohibit (default) / allow with OWNER policy | Prohibit; revisit only with a two-person team problem | No — ADR-023 |
| `OQ-006` | Authority taxonomy and source-to-authority mapping | Accept proposed 7 levels / customize | Accept proposed levels; configure per source | No |
| `OQ-007` | Legal jurisdiction for erasure and audit retention | EU / US / other / multiple | Obtain legal review before production | **Yes for production** |
| `OQ-008` | Who may extend the predicate vocabulary | Migration-only (default) / curator UI | Migration-only in MVP | No |
| `OQ-009` | Reviewer assignment and SLA values | Manual / round-robin; 3-day default due | Manual assignment with round-robin option | No |
| `OQ-010` | Performance targets (NFR-001…003, 008) | Accept targets / revise | Measure against synthetic fixture before accepting | No for design, yes for release gate |
| `OQ-011` | RPO, RTO, backup retention and audit retention | Proposed 5 min / 4 h / 30 days / 7 years | Confirm with owner | **Yes for Phase 8** |
| `OQ-012` | Budget defaults | 120 req/min, 200k tokens/day, USD 5/agent, USD 100/org | Accept as starting values | No |
| `OQ-013` | Credential revocation bound | Immediate DB check, ≤60 s cached grants | Accept; verify by test | No |
| `OQ-014` | Migration tool | node-pg-migrate / other | node-pg-migrate (SQL-first) | No |
| `OQ-015` | Model provider and cost for Phase 2/7 extraction | Provider selection, per-token cost | Choose before estimator tests | No for design |

## 3. Risks

| ID | Risk | Severity | Mitigation | Residual |
|---|---|---|---|---|
| `RSK-001` | Reviewer bottleneck in small organizations | High | `OQ-005`; notification escalation; minimal queue UI | Some friction |
| `RSK-002` | Poor alias coverage weakens entity resolution | High | Record unresolved aliases; curator workflow; never guess | Wrong resolution risk remains if curated badly |
| `RSK-003` | PDF extraction quality | Medium | Evidence quotes verified verbatim; reviewer sees source | Some facts unreviewable |
| `RSK-004` | PostgreSQL job queue under high load | Medium | Batch claiming, indexes, reaper, no Redis until measured | Scale ceiling unknown |
| `RSK-005` | Canonicalization version change forces re-review | Medium | Version field; migration plan; re-review campaign | Cost accepted |
| `RSK-006` | Legal validity of crypto-shredding | High | `OQ-007`; tombstoned authorship; legal-hold flag | Unresolved without legal review |
| `RSK-007` | KMS deletion policy misconfiguration | High | Restore drill asserts erased data cannot return | Requires operational discipline |
| `RSK-008` | RLS + bitemporal query performance | Medium | Real-PG performance tests; indexes | Unknown at 1M revisions |
| `RSK-009` | No semantic search in MVP | Medium | Lexical, entity and graph retrieval; Phase 7 plan | Some conceptual queries fail |
| `RSK-010` | Governance UX complexity | Medium | Screen inventory and journeys in doc 10 | Pilot needed |
| `RSK-011` | Website structure changes break connectors | Medium | Source health, failed revisions, no silent overwrite | Ongoing maintenance |
| `RSK-012` | 8–12 week MVP estimate optimistic | High | Controlled scope, phase gates, explicit exclusions | Estimate not a guarantee |
| `RSK-013` | Premature vector index causes leakage | High | ADR-008; exact allowed-set scan first | Must not shortcut |
| `RSK-014` | Backup key exposure | High | Separate encrypted keys, audited access, restore drills | Operational risk |
| `RSK-015` | Integration credentials leak via logs/errors | High | Secret manager, redaction tests, no plaintext audit | Requires test enforcement |
| `RSK-016` | Synthetic fixture cannot represent real ambiguity | Medium | Add real pilot data after MVP | Pilot dependency |

## 4. Independent review defect ledger

Four independent reviewers examined the actual artifacts with separate objectives: database consistency, security/privacy, product/UX and implementation feasibility. They found **93 concrete defects**. The most consequential are listed here; the full set informed the edits described in the Resolution column.

| ID | Area | Sev | Defect | Resolution |
|---|---|---|---|---|
| `DEF-001` | DB | BLOCKER | `knowledge_items` CHECK forbade required retraction/quarantine transitions while a current revision existed | Fixed: allowed statuses now include `PENDING_REVIEW`, `REJECTED`, `QUARANTINED` |
| `DEF-002` | DB/Sec/Feas | BLOCKER | `approve_revision()` referenced nonexistent `knowledge_revisions.authority` | Fixed: column added; authority captured at proposal time |
| `DEF-003` | DB/Feas | BLOCKER | `to_tsvector(language::regconfig, …)` fails on `en`/`en-US` | Fixed: `language_to_regconfig()` CASE mapping with `simple` fallback |
| `DEF-004` | DB/Feas | BLOCKER | Audit hash trigger passed `jsonb` to `digest(text,text)` with invalid algorithm | Fixed: explicit `convert_to(...::text,'UTF8')` and `'sha256'` |
| `DEF-005` | DB | MAJOR | `UNCLASSIFIED` predicate rejected by CHECK | Fixed: lowercase sentinel allowed |
| `DEF-006` | DB | MAJOR | RLS policy on `audit_events` created but table not `ENABLE`/`FORCE`d | Fixed |
| `DEF-007` | DB | MAJOR | No guard on direct `current_revision_id` updates | Fixed: `trg_guard_current_revision` requiring `app.approval_helper=on` |
| `DEF-008` | DB/Sec | MAJOR | Agent/service `has_permission()` honoured forbidden permissions | Fixed: `<> ALL(ARRAY[...])` plus DB CHECKs on both grant tables |
| `DEF-009` | DB/Feas | MAJOR | Job claiming used `id` instead of `job_id` | Fixed |
| `DEF-010` | DB/Feas | MAJOR | Approval could occur while `VALIDATING` | Fixed: only `PENDING_REVIEW` |
| `DEF-011` | DB/UX | MAJOR | MODIFY state diagram disagreed with interaction table | Fixed: old revision → `REJECTED`, new revision → `PROPOSED` |
| `DEF-012` | DB/Sec/UX | BLOCKER | Many sensitive tables had org-only RLS, exposing personal quotes/credentials/audit | Fixed: parent-workspace helpers (`can_read_revision`, `can_read_target`, `can_read_agent`) applied to policies |
| `DEF-013` | Sec | BLOCKER | `SYSTEM` actor had every permission and was settable via GUC | Fixed: `is_system_hook()` required; allowlisted permissions |
| `DEF-014` | Sec | MAJOR | Grant tables could contain `approve`/`revoke`/etc. | Fixed: CHECK constraints |
| `DEF-015` | Sec | MAJOR | Reviewer identity not bound to current actor | Fixed: review creation via server-side helper; CAS requires `reviewer_id = actor` and USER actor |
| `DEF-016` | Sec/Feas | BLOCKER | CAS allowed an agent to approve someone else's revision | Fixed: unconditional non-USER denial |
| `DEF-017` | Sec | MAJOR | `has_permission()` ignored agent/credential status | Fixed: live agent + credential checks |
| `DEF-018` | Sec/Feas | MAJOR | SERVICE actor had no `can_read_workspace` branch or grants | Fixed: `service_grants` table and SERVICE branches |
| `DEF-019` | Sec | BLOCKER | Crypto-shredding claimed but no ciphertext columns existed | Fixed: ciphertext/DEK/key columns on revisions and evidence |
| `DEF-020` | Sec | MAJOR | Tombstoning only in API projection | Fixed: data-layer tombstoning of `users.email`/`display_name` |
| `DEF-021` | Sec | MAJOR | Erasure map for free-text fields missing | Fixed: explicit erasure map in `05 §8.2` |
| `DEF-022` | Sec | MINOR | Audit metadata minimization was only a comment | Fixed: `guard_audit_metadata()` trigger |
| `DEF-023` | Sec | MAJOR | Credential rotation overlap unenforced | Fixed: `trg_credential_overlap` |
| `DEF-024` | Sec | MINOR | Pool startup check only verified org GUC | Fixed: all context GUCs asserted; `app.system_hook` internal-only |
| `DEF-025` | UX/Feas | BLOCKER | No review-detail endpoint; reviewer could not read proposed content | Fixed: `GET /v1/review-tasks/{id}` with full bundle |
| `DEF-026` | UX/Feas | BLOCKER | No endpoint created the immutable review that CAS requires | Fixed: `POST /v1/reviews` + `reviewId` in approve body |
| `DEF-027` | UX | MAJOR | `FALSE`/`REFUTED` not modeled | Fixed: reviewed `REFUTED` outcome defined in `04 §8` and `10 §4` |
| `DEF-028` | UX | MAJOR | Conflicts invisible on result cards | Fixed: `conflicted` flag, warnings and ranking penalty |
| `DEF-029` | UX | MAJOR | Default search ignored temporal expiry | Fixed: `as_of` defaults to `now()`; expired flagged |
| `DEF-030` | UX | MAJOR | `VALIDATION_ERROR` had no field-code catalog | Fixed: `08 §9.1` codes |
| `DEF-031` | UX | MAJOR | No effective-access, job re-enqueue/cancel or task-assign endpoints | Fixed in `08 §6` |
| `DEF-032` | UX | MAJOR | `review_tasks` had no `workspace_id`/escalation fields | Fixed: columns added |
| `DEF-033` | UX | MINOR | Missing review-task audit events | Fixed: catalog extended |
| `DEF-034` | Fixture | MAJOR | S-15 impossible because GLOBAL grants every member read | Fixed: `PROJECTsecret` with WORKSPACE visibility |
| `DEF-035` | Fixture | MAJOR | S-19 premise impossible (agent cannot read personal workspace) | Fixed: provenance-guard scenario + guard in `08 §4.8` |
| `DEF-036` | Fixture | MAJOR | S-08 impossible for FACT/DECISION/PLAYBOOK without evidence | Fixed: NOTE with waiver |
| `DEF-037` | Fixture | MAJOR | Fixture lacked product entity, named duplicates, CAS pair, owner, policies, hashes | Fixed in `12 §3.1` and `§6` |
| `DEF-038` | Scope | MAJOR | T-413 (P6) in Phase 4 gate; INV-7 mapped to P7 test | Fixed: gates and INV-7 remapped |
| `DEF-039` | Trace | MAJOR | ~40 wrong design references and ~40 shifted test IDs | Fixed: regenerated `01` design/test columns and `14` from an authoritative map |
| `DEF-040` | Feas | BLOCKER | Raw bytes had no MVP persistence | Fixed: `source_revisions.raw_bytes bytea` |
| `DEF-041` | Feas | MAJOR | Connector paging/error contracts incomplete | Fixed: `{documents,nextCursor}`, `ConnectorError` taxonomy, origin-facts vs pipeline-owned revision number |
| `DEF-042` | Feas | MAJOR | Bitemporal queries missed status/transaction predicates | Fixed in `02 §11` |
| `DEF-043` | Feas | BLOCKER | Idempotency could not replay status code; reconciler missing | Fixed: `response_status` column; `idempotency_cleanup` reconciles |
| `DEF-044` | Feas | MAJOR | Job terminal failures retried forever | Fixed: `failure_class` and `DEAD` transition |
| `DEF-045` | Feas | MAJOR | Claim hash shape undefined (aliases vs IDs) | Fixed: `02 §16` canonical claim object and derived entity links |
| `DEF-046` | Feas | MAJOR | T-002 unexecutable (view has no rows) | Fixed |
| `DEF-047` | Feas | MAJOR | KMS stub and encrypted fixture missing | Fixed: fixture constants include destroyable key stub |
| `DEF-048` | Ops | MAJOR | 8–12 week MVP gated on P8 backup/KMS work | Fixed: those requirements relabeled P5/P8 and gates adjusted |

Remaining open items after resolution:

| ID | Item | Why open |
|---|---|---|
| `OQ-007` | Jurisdiction-specific validity of crypto-shredding and audit retention | Requires owner/legal review; cannot be invented |
| `OQ-011` | RPO/RTO/retention numbers | Owner confirmation required |
| `RSK-012` | Estimate still optimistic even after rebaselining | No implementation data available |
| `RSK-016` | Synthetic fixture may not represent real ambiguity | Requires pilot data |
| Minor | Full per-type JSON Schemas and per-kind job payload schemas are referenced as fixture constants rather than reproduced inline | Defined by reference; implementer must publish them before Phase 2 |
| Minor | Notification delivery beyond in-app (email/webhook) is intentionally deferred | Outbox extension point exists |

## 5. Final consistency audit

Executed after the review fixes:

- All test IDs referenced in documents resolve to a test in `12` — **pass**.
- All `NN §M` cross-references resolve to an existing heading — **pass**.
- Every requirement ID in `01` appears in `14` — **pass**.
- Every ADR referenced is defined — **pass**.
- No Phase 7 capability is required by a Phase 1–4 requirement — **pass** after gate and requirement relabeling.

## 6. Completion status

**`DESIGN_READY_WITH_CONDITIONS`**

The blocking architecture defects found in review are resolved in the artifacts. Implementation may be planned, but three conditions remain: legal review of erasure/retention (`OQ-007`), owner acceptance of operational targets (`OQ-010`–`OQ-013`), and publication of the referenced schema constants before Phase 2. The estimate is a planning figure, not a commitment.
