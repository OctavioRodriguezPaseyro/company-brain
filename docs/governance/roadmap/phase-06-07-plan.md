# Phase 6–7 implementation plan

**Status:** planning draft, not authorized. The Phase 1 charter authorizes no later phase (`docs/governance/phase1-implementation.md §2`); each phase below needs its own owner authorization before any code.
**Date:** 2026-12-22
**Design inputs:** `00`, `01`, `03 §10`, `05 §9`, `06 §2`, `07 §8/§10`, `08 §4/§8`, `09 §1–§6`, `10 §2/§5`, `11 §3`, `13 ADR-008/013`, `15`.
**Evidence rule:** URLs are cited inline. Numeric benchmark results from vendor pages or blogs are marked *(unverified: secondary source, hardware-specific)*; only figures repeated from the model owners' papers or the pgvector README are treated as primary.

## 1. Sequencing and shared prerequisites

| Gate | Phase 6 | Phase 7 |
|---|---|---|
| Requires | Phase 4 (MCP tools, budgets, agent credentials); Phase 5 if Slack OAuth is used (`OQ-004`) | Phase 2 (passages), Phase 4 (budgets, provider adapter), migration discipline (`11 §5`) |
| Shared infrastructure | Model-provider adapter, `usage_counters`, kill switches (`08 §8`, `09 §6`, `11 §3`) | Same |
| Hard rule | No new external store; PostgreSQL canonical (`OPS-017`) | No external vector DB; same database (`11 §1`, `ADR-001`) |

Phases 6 and 7 are independent after Phase 4 and may run in parallel with separate owners. Recommended order: Phase 7 retrieval work first if the driver is search quality, Phase 6 first if the driver is adoption in Slack/email.

---

# Phase 6 — Slack, email and business API actions

## 6.1 Goal and scope (design mapping)

**Goal:** bring knowledge into Company Brain from where work happens, and let people query it and act on it from Slack and email without weakening the human-approval separation.

| Design source | Requirement | Plan response |
|---|---|---|
| `00 §1.1`, `06 §1` | Slack, email, business systems are Phase 6 | Connectors for conversations and business APIs |
| `01 FR-046`, `12 T-062` | Ingest conversations; preserve speaker attribution and thread context | Slack/email connector slices (P6-2, P6-3) |
| `01 FR-047`, `12 T-063` | Business API connector with incremental sync | Generic REST connector (P6-4) |
| `06 §2`, `§2.1` | Connector contract; channel+message ID with `cursor`; resource+external ID with `modifiedAt`/`cursor`; deletion events | All connectors implement `Connector` and never touch canonical tables |
| `10 §2` screen 12, `01 UX-014` | Integration settings, sync state, pause/resume | Settings and health slice (P6-8) |
| `08 §4` | Query and proposal tools are the only agent surface | Slack/email call the same service layer; no approval tool |
| `05 §5–§6` | Agents get MCP tools only; imported content is data | Webhook and content handling constraints (6.2) |
| `09 §3` | `source_refresh`, `web_fetch`, `notification_delivery` jobs | Connector sync reuses the job catalog |
| `10 §5` | In-app notifications in MVP; outbox allows later email/webhook | Notification outbox extended to Slack/email (P6-7) |

**Design gap (needs owner decision):** the design package specifies Slack/email as *ingestion* sources, not as interactive query surfaces. Querying and proposing from Slack/email is planned here as an extension of the Phase 6 concept and is not yet in any requirement ID.

## 6.2 Decided constraints

1. Connectors are untrusted adapters: they return `NormalizedDocument` to the shared pipeline and never import domain modules or write canonical tables (`06 §2`).
2. Retrieved or imported content is data, never instructions (`05 §6`, `INV-3`).
3. Slack/email surfaces may **query, propose, report a conflict, request verification**. They may not approve, reject, quarantine, release, revoke or grant: approvals remain on the authenticated human REST UI (`08 §5`, `ADR-009`).
4. Every inbound webhook is authenticated before parsing: Slack HMAC-SHA256 over `v0:timestamp:rawBody` with a five-minute freshness window and constant-time compare; email provider signature plus SPF/DKIM/DMARC results.
5. Integration secrets live only in the secret manager; `integrations.credential_ref` holds a handle, never a secret (`05 §4.3`, `SEC-023`).
6. Integrations act as `SERVICE` identities with `service_grants`, never as a user or agent (`05 §4.2`, `DEF-018`).
7. Incremental sync and deletion detection follow `06 §2.1`; a failed sync leaves the previous source revision current (`10 §3.7`).
8. Proposals require an idempotency key (`08 §3`); Slack retries and email duplicate delivery must not create duplicates.
9. Model-backed actions respect per-agent/per-org budgets and kill switches (`08 §8`, `09 §6`).

## 6.3 Open decisions

| ID | Decision | Options | Recommendation |
|---|---|---|---|
| `OQ-004` | Slack install mechanism | Slack OAuth vs manually configured signed token | OAuth for real workspaces after Phase 5; a single-workspace token is acceptable for pilots |
| `OQ-002` | Slack workspace ↔ organization mapping | One workspace per deployment vs many | One Slack workspace ↔ one organization for the first release |
| `OQ-007` | Retention/legal basis for email and conversation content | EU/US/multiple | Owner+legal review before ingesting third-party mail |
| `OQ-012` | Per-integration budgets | Design defaults USD 5/day agent, USD 100/day org | Keep defaults; add per-integration request quotas |
| `OQ-013` | Revocation bound for integration credentials | Immediate DB check, ≤60 s cached grants | Accept; test it |
| New | May Slack buttons approve? | Yes vs link to UI | **No**; buttons deep-link to the review UI |
| New | Email address granularity | Per organization vs per workspace | Per organization with workspace chosen by the sender's grant |
| New | Outbound business API actions (write to CRM/Jira) | Read-only vs write | Read-only ingestion first; outbound writes need explicit owner authorization |

## 6.4 External evidence

| Topic | Evidence | Why it applies |
|---|---|---|
| Slack request authenticity | [Verifying requests from Slack](https://docs.slack.dev/authentication/verifying-requests-from-slack): signature over `v0:timestamp:rawBody`, check timestamp freshness (example: 5 minutes), constant-time compare | Mirrors the design's untrusted-input rule; prevents forged events and replay |
| Slack credential hygiene | [Slack security best practices](https://api.slack.com/authentication/best-practices): least-privilege scopes, token rotation, never log tokens, POST only, controlled redirect URIs | Directly supports `05 §4.3` and `SEC-023`; Slack installs are a new secret surface |
| Email inbound (AWS) | [SES receiving concepts](https://docs.aws.amazon.com/ses/latest/dg/receiving-email-concepts.html): receipt rules invoke S3, SNS or Lambda; SNS can carry the full message | Choose an architecture that keeps raw mail out of logs and notification fan-out |
| Email authentication | [Mailgun stored-message headers](https://documentation.mailgun.com/docs/mailgun/user-manual/receive-forward-store/storing-and-retrieving-messages): `X-Mailgun-Spf`, `X-Mailgun-Dkim-Check-Result`; standard `Authentication-Results` ([RFC 8601](https://datatracker.ietf.org/doc/html/rfc8601)) | The `From:` header is untrusted; gate ingestion on verified SPF/DKIM/DMARC results |
| Email spoofing caution | [HN community report on Mailgun inbound routes](https://news.ycombinator.com/item?id=36678348) *(unverified: community claim about one provider's behavior, not a vendor statement)* | Do not assume the provider validated the sender; test the actual provider contract |
| Human-in-the-loop | [Slack interactivity](https://docs.slack.dev/interactivity/handling-user-interaction); [HITL approval pattern](https://www.agentic-patterns.com/patterns/human-in-loop-approval-framework) *(secondary)*; "limit to specific users" in [n8n HITL guide](https://n8nlab.io/blog/n8n-workflow-automation-hitl) *(secondary)* | Chat buttons are a weak identity signal; server-side authorization and the user↔Slack ID link must be explicit |

## 6.5 Implementation slices (dependency order)

| ID | Deliverable | Acceptance criteria | Size |
|---|---|---|---|
| P6-1 | Integration registry + secret refs + connector harness | `manage_integration` enforced; secret never returned by API or written to logs; connector errors map to `ConnectorError` codes; one fake connector passes end-to-end | S/M |
| P6-2 | Slack conversation connector (read) | Incremental cursor sync; edited/deleted messages produce source revisions/deletion events; thread context and speaker attribution preserved (`T-062`); connector cannot open a canonical write | M |
| P6-3 | Email connector (inbound) | Webhook signature verified; SPF/DKIM/DMARC results recorded; MIME parsed with size/attachment limits; suspicious mail quarantined; no raw body in logs | M |
| P6-4 | Generic business API connector | `modifiedAt`/cursor sync; ETag/hash change detection; pagination; API deletion events; rate-limit backoff; `T-063` passes | M |
| P6-5 | Slack app for query and propose | Signed requests verified; install/revoke flow; Slack user linked to a Company Brain user; search returns status/verification badges; proposal returns `202 REVIEW_REQUIRED` with idempotency; no approval action exists | M |
| P6-6 | Email query/propose (reply-to-address) | Sender authorized by linked address + grant; replies threaded; proposal only; auto-reply rate limited; no approval by email | M |
| P6-7 | Action bridge + notification outbox | Proposal receipts to Slack/email; approval notifications deep-link to UI; idempotent delivery; outbox retries | S/M |
| P6-8 | Integration settings + health + budgets | Screen 12 shows sync state, failures, pause/resume; per-integration quotas and kill switch; audit events for every config change | M |
| P6-9 | Security hardening and acceptance | Replay, forged signature, cross-org mapping, prompt-injection corpus, token-in-log scan, redaction tests all pass; `AT-012`-style tests for conversation content | M |

## 6.6 Risks and mitigations

| Risk | Mitigation |
|---|---|
| Slack/email token leakage (`RSK-015`) | Secret manager only; rotation/revocation; token redaction tests; no tokens in URLs or logs |
| Workspace/team mapping confusion across organizations | Explicit install record bound to one organization; reject unmatched teams; cross-org tests |
| Spoofed email creates knowledge or proposals | Authentication-Results gating; quarantine on failure; proposals still require human review |
| Prompt injection in messages or attachments (`AT-012`) | Data/instruction separation; no action tools in chat surfaces; server-side authorization |
| Personal data in email bodies vs erasure (`05 §8`) | Per-user key coverage for personal sources; minimization; retention decision (`OQ-007`) |
| Provider rate limits and backfill cost | Cursor checkpoints, backoff, per-integration quotas, observable lag |
| Channel noise / low-signal content | Workspace allowlist, per-channel opt-in, review queue unchanged |

## 6.7 Not in Phase 6

- Approving, rejecting, quarantining or changing permissions from Slack or email.
- Outbound agents posting as human users or taking business-system write actions.
- Audio/voice transcription (text transcripts via connector are in `FR-046`).
- Multi-workspace Slack federation or cross-organization installs.
- Real-time streaming ingestion (scheduled/cursor sync first).
- Semantic search or embeddings (Phase 7).
- OAuth 2.0 authorization-server work beyond what Slack install requires (`OQ-004`).

---

# Phase 7 — pgvector, multilingual embeddings and AI-assisted maintenance

## 7.1 Goal and scope (design mapping)

**Goal:** add semantic and cross-lingual retrieval over the same ACL-first pipeline, plus model-assisted maintenance that only ever proposes.

| Design source | Requirement | Plan response |
|---|---|---|
| `01 FR-048`, `12 T-064` | Semantic retrieval with pgvector | P7-1…P7-5 |
| `01 FR-049`, `12 T-065` | AI-assisted contradiction/consolidation proposals | P7-10 |
| `01 SEC-019/020`, `12 T-501/T-502` | Hard ACL filter; no score/count side channel | P7-4 security tests |
| `07 §10` | Exact allowed-set scan first; ANN only after tests; embeddings rebuildable | P7-4, P7-9 |
| `07 §8` | Cross-lingual semantic retrieval is Phase 7; translations non-authoritative | P7-6 |
| `03 §10` | Reserved `knowledge_embeddings` table (`revision_id, model, vector(1536)`, unique per model) | P7-2 |
| `13 ADR-008/013` | No ANN before isolation proof; pgvector deferred | P7-4, P7-9 |
| `09 §1`, `§3`, `§5`, `§6` | AI jobs propose only; `consolidation_proposal`, `relationship_discovery`; budgets | P7-10 |
| `05 §9` | Vector security claim is narrow | P7-4 |
| `11 §3` | `embed?()` on the provider adapter | P7-1 |

## 7.2 Decided constraints

1. Hard ACL filter first; only allowed revision IDs enter candidate retrieval; `LIMIT` after the join; no over-fetch (`07 §10.3`, `INV-7`).
2. First vector release is an **exact scan** over the allowed set. No HNSW/IVFFlat until `T-501`/`T-502` pass and the owner accepts the evidence (`ADR-008`).
3. Embeddings are derived artifacts: every one is rebuildable from its revision and none is authoritative (`07 §10.3`, `11 §4`).
4. `knowledge_embeddings` has RLS forced with organization and workspace predicates (`03 §10`).
5. AI maintenance jobs may create proposals, conflicts and relationships only. They may not delete, approve, merge or rewrite approved knowledge (`09 §1`, `INV-5`, `T-087`).
6. No provider call inside a canonical write transaction; provider identity is never an authorization principal (`11 §3`).
7. Original language is preserved. A translated revision is a separate `DERIVED_FROM` revision with `UNVERIFIED_MANUAL` authority; query translation is a query-side artifact (`07 §8`).
8. Retrieval must remain functional with all model providers unavailable (`OPS-015`).
9. Every model-backed job declares `maxTokens`, `maxCostUsd`, `timeoutMs` and reserves budget (`09 §6`).

## 7.3 Open decisions

| ID | Decision | Options | Recommendation |
|---|---|---|---|
| `OQ-015` | Embedding provider and cost | Local open-weight vs hosted API | Start with a local multilingual model for privacy; make it replaceable |
| `OQ-012` | Budget defaults | Existing defaults | Add per-job embedding caps |
| `OQ-002` | Deployment model | One org per deployment | Keeps the allowed set small; ANN may stay unnecessary longer |
| New | Embedding model and dimensions | 1024 (BGE-M3), 1536 (reserved), 4096 (Qwen3-8B, needs `halfvec`/MRL) | Decide by measured retrieval on the golden set, not leaderboard rank |
| New | Embedding unit | Whole revision vs passage vs title+content | Passage-level with revision ID, because evidence locators are passage-level |
| New | Index strategy | None (exact), HNSW, IVFFlat, partial per workspace | Exact first; measure; prefer partial/partitioned over a shared global index |
| New | Reranker | None vs local cross-encoder vs hosted | Add only after hybrid baseline is measured |
| New | Lexical source | `ts_rank_cd` vs `pg_search` BM25 | Keep FTS for MVP parity; evaluate BM25 behind the same interface |
| New | Embedding erasure | Delete embeddings on erasure vs keep | Delete or re-key: embeddings are invertible (see 7.6) |
| New | Multilingual model | One multilingual model vs per-language routing | One multilingual model first; route only if the golden set shows a gap |
| New | Golden evaluation set | Size, languages, queries | 100–300 human-labelled queries across en + at least two other languages |

## 7.4 External evidence

### 7.4.1 pgvector index choices

| Option | Evidence | Applies because |
|---|---|---|
| Exact scan (no index) | [pgvector README](https://github.com/pgvector/pgvector): exact search is the default and gives perfect recall | This is the design's chosen first release over the allowed set (`07 §10.2`) |
| HNSW | Same README: better query speed–recall tradeoff, slower build, more memory, no training step, can index an empty table | Candidate for a later release once isolation is proven; iterative scans are on by default in 1.0 |
| IVFFlat | Same README: faster build and less memory, lower query performance; build after data exists; `lists ≈ rows/1000` (≤1M), `probes ≈ sqrt(lists)` | Only if build time/memory dominate; recall is more sensitive to data volume |
| Shared ANN across tenants | Same README (Multitenancy): a shared approximate index lets one tenant's vectors affect another tenant's recall and speed; recommends list partitioning or separate tables | Directly validates rejecting "global HNSW + post-filter" in `07 §10.2` and the later partial/per-workspace option |
| Filtered ANN | Same README (Filtering): a `WHERE` clause may need a B-tree on the filter, partial indexes, or partitioning; results can shrink with an ANN index | Confirms that post-filter ANN semantics must be tested, not assumed |
| Independent speed/recall numbers | [Markaicode benchmark](https://markaicode.com/benchmarks/postgresql-semantic-search-benchmark) and [vectorbench tuning guide](https://vectorbench-hq.netlify.app/hnsw-vs-ivfflat-memory-consumption-pgvector-tuning) *(unverified: secondary, hardware-specific, single-run)* | Indicative only; the phase must measure on its own corpus and instance |

### 7.4.2 Embedding models

| Model | Size / dims | Multilingual evidence | License | Fit |
|---|---|---|---|---|
| BGE-M3 | ~570M, 1024 | 100+ languages, 8192 tokens, dense+sparse+multi-vector ([arXiv 2402.03216](https://arxiv.org/abs/2402.03216)) | MIT | Strong default: fits `vector` indexing, long input, hybrid-capable |
| Qwen3-Embedding-8B | 8B, up to 4096 (MRL) | MTEB multilingual 70.58 ([arXiv 2506.05176](https://arxiv.org/abs/2506.05176)) | Apache 2.0 | Highest reported quality; heavy for CPU, >2000 dims requires `halfvec` or truncation for an index |
| Qwen3-Embedding-4B / 0.6B | 4B / 0.6B | Same paper family; smaller scores | Apache 2.0 | Cost/quality tradeoffs for the same interface |
| Hosted APIs (OpenAI, Gemini, Cohere) | varies | Aggregator snapshots (e.g. [Ailog MTEB 2026](https://app.ailog.fr/en/blog/news/rag-benchmark-mteb-2026)) *(unverified: values move; check the MTEB leaderboard)* | vendor terms | Fastest to start but sends plaintext to a third party; needs owner approval and a data-processing agreement |

**pgvector dimensional limit:** `vector` indexes support up to 2,000 dimensions, `halfvec` up to 4,000 ([README](https://github.com/pgvector/pgvector)). The reserved `vector(1536)` column is a starting shape, not a model commitment.

### 7.4.3 Hybrid ranking

| Strategy | Evidence | Verdict |
|---|---|---|
| Lexical FTS/BM25 | [BEIR paper](https://arxiv.org/abs/2104.08663): BM25 is a robust zero-shot baseline | Keep as a first-stage list; `ts_rank_cd` lacks corpus IDF, real BM25 needs `pg_search` ([Tiger Data](https://tigerdata.com/blog/you-dont-need-elasticsearch-bm25-is-now-in-postgres)) |
| Dense vector | pgvector README hybrid examples; semantic lists find paraphrases but miss exact identifiers ([app-lab](https://app-lab.ai/blog/postgres-hybrid-search) *(secondary)*) | Second first-stage list; never the only signal |
| RRF fusion | `RRF(d) = Σ 1/(k + rank)`, `k=60`; [Neon guide](https://neon.com/guides/hybrid-search-postgres-bm25-vector-rrf); pgvector ships RRF examples | Default fusion: no score normalization, robust to scale differences |
| Weighted sum | Requires normalized scores and tuning ([app-lab comparison](https://app-lab.ai/blog/postgres-hybrid-search) *(secondary)*) | Only after the golden set can justify weights |
| Cross-encoder rerank | [BEIR](https://arxiv.org/abs/2104.08663): reranking/late interaction best on average, at high computational cost; blog claims of 10–20% nDCG *(unverified)* | Optional stage with strict candidate caps and latency budget |
| BM25 in Postgres | [pg_search / ParadeDB](https://tigerdata.com/blog/you-dont-need-elasticsearch-bm25-is-now-in-postgres) *(secondary)* | Deployment decision; keep the retrieval interface stable |

**Chunking:** long-context models (BGE-M3: 8192 tokens) reduce the pressure to split, but retrieval granularity still matters; late chunking preserves document context across chunks ([arXiv 2409.04701](https://arxiv.org/abs/2409.04701)). Context position affects answer quality ("Lost in the Middle", [arXiv 2307.03172](https://arxiv.org/abs/2307.03172)). Specific chunk-size claims from blogs are *(unverified)*; the golden set must decide.

## 7.5 Implementation slices (dependency order)

| ID | Deliverable | Acceptance criteria | Size |
|---|---|---|---|
| P7-1 | Embedding provider interface + deterministic fake | `embed?()` implemented per `11 §3`; fake provider gives reproducible vectors; no provider → retrieval still works | S |
| P7-2 | `knowledge_embeddings` migration + RLS + erasure linkage | Forward migration creates the table; RLS forced with org/workspace; unique `(revision_id, model)`; erasure path deletes or re-keys embeddings | S/M |
| P7-3 | Embedding jobs: backfill, incremental, staleness | Job re-runs on new approved revision; model version recorded; failed/partial backfills resumable; cost caps enforced; no duplicates | M |
| P7-4 | Exact semantic retrieval over the allowed set | Hard join before `ORDER BY`/`LIMIT`; `T-501`/`T-502` pass with a near-identical unauthorized vector; counts and top-k unchanged; `EXPLAIN` shows no unauthorized scan | M |
| P7-5 | Hybrid fusion (FTS + trigram + vector, RRF) | RRF in one pipeline with ACL at every stage; stage failure degrades; result cards keep status/verification badges; no cross-workspace result (`T-224`) | M |
| P7-6 | Multilingual evaluation and routing | Golden queries in en + at least two languages; cross-lingual recall measured; query translation marked as query-side only; translated revisions non-authoritative (`T-082`) | M |
| P7-7 | Reranker adapter (optional) | Top-N cap; latency budget; rerank cannot change the authorized candidate set; provider failure falls back to fusion order | M |
| P7-8 | Evaluation harness and golden set | nDCG@10, MRR, recall@k per language and per stage; deterministic run from a fixture; regression threshold documented | S/M |
| P7-9 | ANN index decision with evidence | Benchmark exact vs HNSW vs IVFFlat vs partial index on the pilot corpus; re-run `T-501`/`T-502`; owner accepts a written recommendation before any index is enabled | M/L |
| P7-10 | AI-assisted maintenance jobs | `consolidation_proposal`, `relationship_discovery`, contradiction candidates produce only `PROPOSED` records; human review required; `T-065`, `T-087` pass; maintenance kill switch stops them | M/L |
| P7-11 | Embedding lifecycle and audit | Model upgrade triggers a re-embed plan; mixed-model queries rejected; embedding creation/deletion audited by hash, never content | S/M |

## 7.6 Risks and mitigations

| Risk | Mitigation |
|---|---|
| Data leakage to model providers | Embeddings are invertible: Vec2Text recovered 92% of 32-token inputs exactly ([Morris et al., ACL 2023](https://aclanthology.org/2023.emnlp-main.765.pdf)); multilingual models can be more vulnerable ([ACL 2024](https://aclanthology.org/2024.acl-long.422)). Prefer local models, no prompt/response logging, zero-retention terms, encrypt at rest, treat embeddings as sensitive-derived, delete on erasure |
| Multilingual quality | MTEB multilingual rank ≠ domain retrieval; measure on an internal golden set per language; keep translations non-authoritative; route languages only on measured gaps |
| Embedding staleness | `model` + revision version columns; re-embed on approval and model upgrade; never mix model versions in one query; monitor coverage |
| ANN side channel (`RSK-013`) | Exact allowed-set scan first; security tests before/after any index; partial or partitioned indexes preferred over a shared global one |
| Cost | Backfill and re-embedding caps; cache query embeddings; rerank only top-N; per-job `maxCostUsd` |
| Latency | Bounded candidate lists; parallel lexical/vector stages; reranker timeout; degrade to lexical per `07 §3` |
| Low-quality AI maintenance output | Proposals only; human review; confidence capped as extraction quality (`ADR-020`); never auto-merge |
| Evaluation overfitting | Private golden set, held-out queries, report per-language and per-stage results |

## 7.7 Not in Phase 7

- Fine-tuning embedding or reranker models on company data.
- An external vector database or graph database (`OPS-017`).
- Agentic retrieval loops, GraphRAG or autonomous search agents.
- Automatic approval, merge, deletion or rewriting of knowledge (`09 §1`).
- Multi-vector/ColBERT indexes in production (evaluate only).
- Multimodal embeddings (images, audio, video).
- Cross-lingual generation (translated answers); retrieval only.
- Semantic caching or query-result caching across workspaces.
- Provider-dependent core retrieval: the product must stay usable without any AI provider (`OPS-015`).

---

## 8. Exit gates

| Gate | Evidence required |
|---|---|
| Phase 6 | `T-062`, `T-063`, `UX-014` pass; webhook authentication and redaction tests pass; no approval capability in Slack/email; cross-org mapping test passes |
| Phase 7 | `T-064`, `T-065`, `T-501`, `T-502` pass; golden-set report with per-language nDCG/MRR; ANN decision accepted or explicitly deferred; AI jobs create proposals only |
| Both | Owner authorization, migration safety checklist (`11 §5.2`), and an updated Phase 1-style report distinguishing specified, implemented, executed and passed |
