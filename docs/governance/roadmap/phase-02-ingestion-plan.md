# Phase 2 implementation plan — Ingestion

**Status:** Plan only. Not an authorization to implement.
**Phase:** 2 — Ingestion (connectors, document parsing, extraction into proposals).
**Design basis:** `06-INGESTION-AND-PROVENANCE.md` (primary), with `02 §4, §5, §8, §13.2`, `03 §6, §13, §16`, `05 §1, §5, §6, §8`, `09 §2–§7`, `15 §2, §3, §6`.
**Governance note:** the Phase 1 charter explicitly excludes ingestion connectors, extraction models and parsers, and states that no further phase is authorized by it (`docs/governance/phase1-implementation.md` §2, §6). Executing any slice below requires a new owner authorization.

## 1. Goal and scope

**Goal.** Turn untrusted external material into immutable `source_revisions` and, from those, `PROPOSED` knowledge revisions with verbatim, located evidence — never into approved knowledge. The pipeline is the only path from a connector to the canonical repository (`06 §1, §3`).

| Capability | Design reference | Phase 2 deliverable |
|---|---|---|
| Connector contract and adapter isolation | `06 §2, §2.1` | TS interface, conformance kit, manual/text connectors |
| Website connector | `06 §2.2` | Crawl with robots.txt, allowlist, depth and rate limits |
| Document parsing (PDF, text) | `06 §2.3, §4.3` | Parser port + sandboxed extraction with page/char locators |
| Source revisions and hashing | `06 §4`, `02 §4`, `03 §6` | Hash-based revision detection, supersession, raw-byte preservation |
| Pipeline stages and retries | `06 §3.1, §3.2` | Job kinds `web_fetch`, `document_extract`, `candidate_extract`, `validate_proposal`, `source_refresh` (`09 §3`) |
| Candidate extraction and validation | `06 §5` | Structured JSON extraction, quote/locator verification, `PROPOSED` revisions |
| Deduplication | `06 §7` | `pg_trgm` near-duplicate `conflicts` rows, no auto-merge |
| Untrusted-input handling | `06 §9`, `05 §6` | Injection scan as metadata, quarantine route, negative tests |
| Provenance | `06 §6`, `02 §8` | Evidence rows with source revision, locator, quote, pipeline/model metadata |

Out of scope is listed in §7.

## 2. Already-decided constraints

| Constraint | Source |
|---|---|
| Connectors are untrusted adapters: no DB access, no domain imports, no review decisions | `06 §2` |
| Raw bytes are preserved inline in `source_revisions.raw_bytes` for the MVP; the pipeline owns the hash, not the connector | `06 §4.1`, `03 §6`, `DEF-040` |
| Revision identity is `(source_id, raw_content_hash, normalization_version)`; byte-identical refetch is a no-op | `06 §4.2`, `03 §6`, `INT-019`, `INT-020` |
| Model adapters return structured JSON only and never receive write or approval tools | `06 §5`, `05 §5`, `ADR-009` |
| All model output becomes `PROPOSED` revisions; humans approve | `02 §6.2`, `ADR-009` |
| Extraction confidence is metadata, never P(truth) and never auto-approval | `02 §13.2`, `ADR-020` |
| Evidence is append-only with locator + verbatim quote; a URL alone is insufficient | `02 §8`, `06 §6` |
| Source change marks evidence `REQUIRES_VERIFICATION`, it does not falsify knowledge | `06 §8`, `INT-022` |
| Extractors run without network access and never execute scripts, macros or formulas | `05 §6.3`, `06 §9.1` |
| Job queue is PostgreSQL `FOR UPDATE SKIP LOCKED`; no Redis/BullMQ | `ADR-011`, `09 §2` |
| Jobs run as `SERVICE`, cannot approve, quarantine or release | `09 §7` |
| OAuth is out of the MVP; credentials live behind a secret-manager handle | `ADR-010`, `05 §4.3`, `06 §2` |
| TypeScript/Node on Fastify, `node-pg-migrate` | `ADR-016`, `ADR-017`, Phase 1 charter |

## 3. Open decisions Phase 2 must settle

| ID | Question | Options | Plan recommendation |
|---|---|---|---|
| `OQ-015` | Model provider and per-token cost for candidate extraction | Provider A/B, local model, none | Provider-agnostic adapter; ship a no-provider mode that still ingests and parses |
| `OQ-003` | Object storage for raw bytes | Inline `bytea` forever vs. object storage later | Keep inline now; define a size threshold and a `raw_locator` migration trigger |
| `OQ-006` | Authority taxonomy and source→authority mapping | Accept 7 levels vs. customize | Accept; set `default_authority` per connector kind, curator override |
| `OQ-012` | Budget defaults | 120 req/min, 200k tokens/day, USD 5/agent, USD 100/org | Accept as starting values; per-job `maxTokens`/`maxCostUsd`/`timeoutMs` required |
| `P2-OQ-1` | Parser backend | Pure-TS (pdf.js/pdfium), Tika sidecar, docling/MinerU sidecar, managed LlamaParse | Pluggable port; pure-TS text-layer default; sidecar optional; managed only with owner consent |
| `P2-OQ-2` | Isolation mechanism for extractors | In-process, worker thread, child process, container per parse | Child process with OS limits in MVP; container when deployment supports it |
| `P2-OQ-3` | OCR for scanned PDFs | None (fail), Tesseract, VLM OCR | None in Phase 2: image-only pages → `FAILED` with `NO_TEXT_LAYER`, never empty text |
| `P2-OQ-4` | Passage segmentation and `passageId` stability | Page-based, heading-based, fixed window | Deterministic page/section-based with offsets; version the segmenter |
| `P2-OQ-5` | Crawl defaults | Depth, page cap, per-host rate, interval | Depth 3, 500 pages/source, 1 req/s/host, daily refresh; all owner-configurable |
| `P2-OQ-6` | Webhook support | Poll only vs. webhook + poll reconciliation | Poll only in Phase 2; Standard Webhooks verification when added (`OQ-004` applies) |
| `P2-OQ-7` | DOCX/XLSX | Now vs. Phase 2b | Phase 2b after the PDF adapter is stable; XLSX must keep sheet/cell locators (`06 §2.3`) |
| `P2-OQ-8` | Source ACLs | Workspace-scoped sources vs. per-document ACL mirroring | Workspace-scoped sources in Phase 2; reserved `source_acl` shape for Phase 6 connectors |
| `P2-OQ-9` | Publication of referenced schema constants | Publish now vs. before coding | Publish `CandidateSchema`, per-kind job payloads and per-type JSON Schemas first (`15 §6` condition) |

## 4. External evidence

### 4.1 Document parsing

- **Apache Tika** is a mature format-detection/extraction library, but its own security docs are explicit that parsing untrusted documents is unsafe in-process: `tika-server` "is not a security boundary", limits bound output but not the work to produce it, and 4.x provides `tika-pipes` to parse each document in its own JVM with timeouts and memory caps (https://tika.apache.org/security-model.html, https://tika.apache.org/docs/4.3.x/security.html, https://tika.apache.org/docs/4.2.x/advanced/setting-limits.html). A PDF XXE, CVE-2025-66516, was fixed only in tika-core 3.2.2 (https://www.upwind.io/blog/research/apache-tika-rce-cve-2025-66516). **Why it applies:** Company Brain ingests hostile PDFs and web pages; the parser must be an isolated, resource-capped process, and parser CVEs are a standing operational risk.
- **Docling** (IBM Research, MIT) converts 30+ formats and emits a typed document object with layout, tables and reading order; its PDF pipeline uses docling-parse or pypdfium2 as backends (https://docling-project.github.io/docling/examples/run_with_formats, https://docling.org/formats). **Why it applies:** it is the best-evidenced open-source option for structured locators (headings, tables, page mapping), but it is Python and heavy, so it belongs behind the parser port as a sidecar, not in the Node process.
- **MinerU** (OpenDataLab) is a high-accuracy PDF/Office parser with pipeline, VLM and hybrid backends; its release notes self-report OmniDocBench v1.5 = 86.2 for the 3.x pipeline backend and describe native DOCX/PPTX/XLSX support (https://github.com/opendatalab/MinerU). **Why it applies:** it is a candidate for the optional high-accuracy sidecar, especially for scanned/complex PDFs, but GPU/Python operations argue against making it the default.
- **Unstructured** covers 25+ file types with `fast`, `hi_res` and `ocr_only` strategies; `fast` is rule-based and roughly 100× faster than image-to-text models, while `hi_res` is model-based and needed for tables/layout (https://docs.unstructured.io/open-source/concepts/partitioning-strategies). **Why it applies:** it shows the same quality/speed split we must expose as a parser strategy, and that text-only extraction is acceptable when the document has a text layer.
- **LlamaParse** is a managed high-accuracy parser. Its docs state uploaded files and jobs are cached for 48 hours by default, that customer-managed keys are not supported on the managed service, and that self-hosting is an Enterprise BYOC Helm deployment where "self-hosting alone does not establish fully local processing" (https://developers.llamaindex.ai/llamaparse/general/data_retention/, https://developers.llamaindex.ai/llamaparse/general/enterprise-readiness/data-privacy-security/, https://developers.llamaindex.ai/llamaparse/self_hosting/). **Why it applies:** Company Brain's value proposition is provenance and privacy; sending raw company documents to a third party needs explicit owner consent and cannot be the default.
- **PDF text-layer quality varies by engine.** A community benchmark over 41 libraries reports PDFium-based JS extraction at ~2,228 pages/s and pdf.js (`unpdf`) at ~1,335 pages/s with similar 85% text accuracy on its corpus, and pdf.js using far more memory (https://github.com/zakiego/pdf-bench). The methodology is community-run, not peer-reviewed, so treat the numbers as *unverified* directional evidence: benchmark on our own corpus before choosing a default.
- **Benchmarks exist and should gate the parser choice:** OmniDocBench (CVPR 2025, 1,300+ annotated PDF pages across document types, scoring text, tables, formulas and reading order) is the most-cited open benchmark (https://github.com/opendatalab/OmniDocBench).

### 4.2 Connector frameworks and sync

- **Onyx** (open source) has three connector shapes: `LoadConnector` (full state), `PollConnector` (time-window polling) and `CheckpointedConnector` (a resumable checkpoint per batch) (https://github.com/onyx-dot-app/onyx/blob/main/backend/onyx/connectors/interfaces.py). Its GitHub connector persists a cursor URL in the checkpoint, falls back to cursor pagination when offset pagination breaks, and deliberately subtracts 3 hours from the poll start time because GitHub delivers updates late (https://github.com/onyx-dot-app/onyx/blob/main/backend/onyx/connectors/github/connector.py). **Why it applies:** Company Brain's `Connector` contract already mirrors this shape (`discover`, `getRevision`, `fetch(cursor)`, `detectDeletion`); the 3-hour lookback is direct evidence that `modifiedAt` cursors need a safety window while hash-based detection does not.
- **Onyx permission sync** mirrors source ACLs on a schedule, is a paid-edition feature, and "fails closed": a failing sync can remove users' access to private documents (https://github.com/onyx-dot-app/onyx-foss/blob/main/documentation/admins/connectors/overview.mdx, https://docs.onyx.app/admins/connectors/official/github). **Why it applies:** source-ACL mirroring is a Phase 6 concern (business APIs), not Phase 2 (manual/web/PDF/text). Phase 2 must not pretend workspace scope equals source ACLs; it should record the source's scope explicitly.
- **Airbyte** implements cursor-based incremental sync with state checkpointing, and its own reliability guidance notes the classic blind spot: if a source updates a record without touching the cursor column, incremental sync misses it; idempotent writes must come first (https://docs.airbyte.com/platform/next/connector-development/config-based/understanding-the-yaml-file/incremental-syncs, https://airbyte.com/data-engineering-resources/prevent-data-downtime). **Why it applies:** `incrementalFetch: 'hash' | 'cursor' | 'modifiedAt'` (`06 §2`) trades correctness for cost exactly this way; for Phase 2 sources, hash is always available and is the safest default.
- **Webhooks vs. polling:** webhooks lower latency but introduce missed events, ordering and replay concerns, while polling is self-healing and simpler to operate; production systems usually use webhooks as a trigger and polling as reconciliation (https://www.partnermatch.co/blog/webhooks-vs-polling). If webhooks are added, the Standard Webhooks spec defines the verification contract: HMAC over `webhook-id.timestamp.raw-body`, timestamp tolerance, constant-time compare and `webhook-id` as the idempotency key (https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md). **Why it applies:** Phase 2 is poll-driven by design; webhook support is an optimization to defer, and if added must verify against the raw body, never re-serialized JSON.

### 4.3 Options and trade-offs

**Parser options**

| Option | Locators / structure | Offline | Ops cost | Quality evidence | Verdict |
|---|---|---|---|---|---|
| Pure-TS pdf.js / pdfium WASM | Page + char offsets; no layout model | Yes | Low | ~85% text accuracy in a community benchmark (`unverified`) | Default for text-layer PDFs |
| Apache Tika sidecar (Java) | Page + structured XHTML | Yes | Medium; own JVM and limits | Mature, but untrusted-input DoS and CVE history | Viable generic fallback |
| Docling sidecar (Python) | Rich typed document, tables, reading order | Yes | High (models, Python) | Strong structure; slower; lower OCR scores in secondary benchmarks | Optional high-accuracy adapter |
| MinerU sidecar (Python/GPU) | Rich markdown/JSON; formulas/tables | Yes | High (GPU) | Self-reported OmniDocBench 86.2 | Optional for complex scans |
| LlamaParse (managed) | Rich, provider-defined | No (data leaves) | Low ops, per-page cost | Good vendor/independent numbers | Only with explicit owner consent |

**Connector framework options**

| Option | Fit | Cost | Verdict |
|---|---|---|---|
| In-house thin framework on the `06 §2` contract + conformance kit | Exact match to the normative interface | S/M | **Chosen** |
| Onyx-style base classes copied | Proven shapes (load/poll/checkpoint) | M | Use as design reference, not dependency (Python) |
| Airbyte CDK / low-code connectors | Huge catalog, but YAML-driven and Python | L | Not for Phase 2; consider for Phase 6 business APIs |
| Unified API vendor (Nango/merge-style) | OAuth and many SaaS sources | Recurring cost, data path through vendor | Not in Phase 2 |

**Sync model options**

| Model | Freshness | Correctness | Cost | Verdict |
|---|---|---|---|---|
| Full rescan + raw hash | Poor | Exact; no missed updates | High fetches | Website: hash every fetch, but only re-extract on change |
| Cursor (`cursor`) | Good | Depends on API semantics; needs lookback | Low | Reserve for Phase 6 conversations/APIs |
| `modifiedAt` + lookback | Good | Can miss if the source lies about timestamps | Low | Phase 6 only; document the lookback |
| Webhook + poll reconciliation | Best | Needs signature verification, dedup, replay handling | Medium | Deferred (`P2-OQ-6`) |

## 5. Implementation slices (dependency order)

Size scale: **S** ≤ 1 week, **M** 1–2 weeks, **L** 2–4 weeks (one engineer, including tests).

### S1 — Ingestion persistence and revision service (M)
**Deliverable.** Repositories for `integrations`, `sources`, `source_revisions`; hash-based revision detection per `06 §4.2`; supersession of the previous `CURRENT`; audit events `ingest.duplicate`/`source.revision_created`; no connector code.
**Acceptance criteria.**
- [ ] Re-importing identical bytes creates no revision and emits `ingest.duplicate` (`T-084`).
- [ ] New bytes create `revision_number = max+1`, mark the previous revision `SUPERSEDED`, and never update old rows (`INT-004`).
- [ ] The unique `(source_id, raw_content_hash, normalization_version)` constraint is exercised by a concurrent-insert test.
- [ ] Cross-workspace reads return no rows under RLS (`03 §13`).

### S2 — Job catalog and worker skeleton (M)
**Deliverable.** Registered kinds `web_fetch`, `document_extract`, `candidate_extract`, `validate_proposal`, `source_refresh` with payload schemas from `15 §6` condition; idempotency keys from `09 §3`; retry policy from `06 §3.2`; lease re-check before canonical writes; budget fields for model jobs.
**Acceptance criteria.**
- [ ] Same key + same fingerprint replays; same key + different payload is rejected (`INT-007`, `INT-008`).
- [ ] A worker whose lease expired cannot commit canonical changes (`T-301`).
- [ ] Model jobs stop under the maintenance kill switch; deterministic jobs and retrieval continue (`T-306`).

### S3 — Connector contract, conformance kit and manual/text connector (M)
**Deliverable.** The `06 §2` TypeScript interfaces, an error taxonomy mapping (`NOT_FOUND`, `GONE`, `RATE_LIMITED`, `UNAUTHENTICATED`, `TIMEOUT`, `INVALID_CONTENT`, each with `retryable`), a conformance test kit with fake credentials/clock, and the manual + plain-text connectors (extending `src/services/sources.ts`).
**Acceptance criteria.**
- [ ] Dependency test proves no connector imports `src/modules` domain code or opens a DB connection.
- [ ] Conformance kit runs every connector against: timeout, rate limit, invalid content, auth failure and deletion cases.
- [ ] No connector output reaches the DB except through the pipeline's revision service.

### S4 — Parser port and sandboxed document extraction (L)
**Deliverable.** A `DocumentParser` port (`parse(bytes, mimeType) → pages/text/passages`), pure-TS default adapter, optional HTTP sidecar adapter, magic-byte MIME verification, enforced size/page limits before parsing (default 50 MB / 500 pages), encrypted PDF → `FAILED`, image-only pages → `FAILED` with `NO_TEXT_LAYER`, per-parse time and memory caps in a child process.
**Acceptance criteria.**
- [ ] A file renamed `.pdf` but containing HTML is rejected by magic bytes.
- [ ] Oversized files are rejected before the parser is invoked.
- [ ] A decompression-bomb fixture terminates the child process without affecting the worker, and the revision becomes `FAILED`.
- [ ] Every page keeps its 1-based page number and char offsets (`06 §4.3`).
- [ ] Encrypted PDFs are `FAILED` with a safe message; no content is stored.

### S5 — Canonicalization, passages and extracted-text hash (M)
**Deliverable.** NFC + CRLF→LF normalization, per-line trailing-whitespace stripping, deterministic passage segmentation with stable `passageId`, ordinal, language hint and locator; `extracted_text_hash` per `06 §4.1`.
**Acceptance criteria.**
- [ ] Two runs over the same revision produce byte-identical passages and hash.
- [ ] Any candidate quote resolves verbatim to exactly one passage, or is rejected.
- [ ] Changing the segmenter changes a version field and never silently reinterprets old passages.

### S6 — Suspicious-content scan and quarantine routing (M)
**Deliverable.** Heuristic scanner (instruction-like sentences, hidden/override text patterns, fake system-message markers), secret-pattern redaction for logs/audit, `suspicious_signals` stored as metadata, `VALIDATING → QUARANTINED` routing.
**Acceptance criteria.**
- [ ] All `06 §9.2` negative fixtures are detected as signals or quarantined: PDF injection text, hidden web text, fake system message, macro-bearing file, extractor/browser payload mismatch.
- [ ] A clean scan grants nothing and a flagged scan does not itself set permissions (`AT-023`, `T-217`).
- [ ] No secret-like string appears in logs or audit metadata (`T-060`).

### S7 — Entity resolution stage (M)
**Deliverable.** Implementation of `02 §5.5` alias resolution against `entity_aliases`, recording `entity_resolution_candidates` and `unresolved_aliases`; workspace-scoped disambiguation; no fuzzy auto-selection.
**Acceptance criteria.**
- [ ] An alias with two entity matches becomes `AMBIGUOUS` and cannot be a claim subject (`T-019`, `INT-014`).
- [ ] An unresolved alias blocks proposal creation (`02 §16`).
- [ ] Resolution is deterministic for the same inputs and workspace.

### S8 — Candidate extraction adapter and evidence attachment (L)
**Deliverable.** Provider-agnostic model adapter returning only `CandidateSchema` JSON; schema validation; verbatim `quote_hash` verification against passages; locator resolution; `pipelineVersion` recorded; prompt with fixed system message and data-only passages; no-provider mode that records `EXTRACTION_DISABLED` and leaves sources parsed but unproposed.
**Acceptance criteria.**
- [ ] Invalid JSON retries then fails with `INVALID_JSON`; no proposal is created.
- [ ] A fabricated quote or a locator outside the passage is rejected (`T-027`).
- [ ] Model timeout/cancel leaves canonical state unchanged (`T-313`).
- [ ] The injected-PDF fixture produces at most a flagged/blocked candidate, never an approval or tool call (`T-228`, `AT-012`).

### S9 — Proposal transaction, validation and duplicate scan (M)
**Deliverable.** Single transaction creating `knowledge_revisions` + claims + entity links + evidence in `PROPOSED`; `validate_proposal` routing to `PENDING_REVIEW`/`REJECTED`/`QUARANTINED`; `pg_trgm` near-duplicate scan (≥ 0.85) producing `conflicts(DUPLICATE)`.
**Acceptance criteria.**
- [ ] Any error rolls back the whole proposal; no orphan claims or evidence (`INT-011`).
- [ ] `FACT`/`DECISION`/`PLAYBOOK` without an `ACTIVE` evidence row cannot reach `PENDING_REVIEW` (`02 §8`).
- [ ] A near duplicate creates a conflict row and no merge (`INT-024`).
- [ ] Extraction failure does not block retrieval of existing knowledge (`T-319`).

### S10 — Website connector and crawler (L)
**Deliverable.** Seed URL + allowlist configuration, robots.txt compliance, redirect resolution, URL canonicalization (lowercase host, tracking-parameter stripping), depth/page caps, per-host rate limit, raw-hash change detection, `404/410 → DELETED_AT_SOURCE`, JS-dependent page → `FAILED`.
**Acceptance Criteria.**
- [ ] A robots-disallowed path is never fetched.
- [ ] The same page fetched twice with unchanged bytes creates no new revision.
- [ ] A 410 marks the source `DELETED_AT_SOURCE` and keeps all revisions and evidence.
- [ ] A redirect chain resolves to one canonical URL, and tracking parameters do not create duplicate sources.
- [ ] A JS-only page becomes `FAILED`, not an empty-text revision.

### S11 — End-to-end acceptance corpus and operations (M)
**Deliverable.** Fixture corpus (clean PDF, scanned PDF, text, website snapshot, malicious PDF, duplicate pair), source-health reporting, operator runbook, and coverage of every box in `06 §11`.
**Acceptance criteria.**
- [ ] Every `06 §11` checkbox has an executed test mapped to a `12` test ID.
- [ ] The full corpus run is reproducible and leaves no `PROPOSED` revision without evidence.
- [ ] Source health shows last sync, failures and dead-letter jobs without exposing content.

## 6. Risks and mitigations

| Risk | Area | Mitigation | Reference |
|---|---|---|---|
| Malicious document crashes or exploits the parser | Security | Child-process isolation with heap/time limits, no network, no script execution, patched parser, fuzz fixtures | `RSK-003`, `05 §6.3`, Tika security model |
| Prompt injection in documents steers extraction | Security | Data-only prompt sections, schema-constrained output, no tools, scan as metadata, quarantine route, negative tests | `06 §9`, `AT-012`, `AT-013` |
| Zip bomb / decompression bomb / macro payload | Security | Size and page limits before parsing, archive limits, no macro execution, timeout | `05 §6.3`, `S-07` |
| Parser CVE (e.g. PDF XXE) | Security | Pin and patch, isolate, treat parser output as untrusted, no per-request parser config | CVE-2025-66516 |
| Source ACLs are assumed equal to workspace scope | Permissions | Phase 2 connectors are workspace-scoped only; record source scope; reserve per-document ACL sync for Phase 6; never claim ACL parity | `P2-OQ-8`, Onyx permission-sync evidence |
| Credentials leak via errors, logs or job payloads | Security | `credential_ref` only, redaction tests, no secrets in audit | `RSK-015`, `05 §4.3` |
| Extraction invents or mangles quotes | Provenance | Verbatim quote hash check against the stored revision; locator required; reviewer sees the source | `RSK-003`, `02 §8` |
| Cursor-based sync misses updates | Correctness | Hash-first for Phase 2; lookback window documented for any `modifiedAt` source | Airbyte/Onyx evidence |
| Website changes break the crawler | Operations | Failed revisions, source health, no silent overwrite, allowlist | `RSK-011` |
| Model cost or timeout runaway | Operations | Per-job `maxTokens`/`maxCostUsd`/`timeoutMs`, budget reservation, circuit breaker, kill switch | `09 §6`, `OQ-012` |
| Weak alias coverage corrupts resolution | Knowledge | Record unresolved aliases, curator workflow, never guess, ambiguity blocks claims | `RSK-002`, `02 §5.5` |

## 7. Not in Phase 2

- Business-API, Slack, Teams, email or conversation connectors (Phase 6) and any OAuth flow (`ADR-010`).
- Per-document source-ACL mirroring or permission sync; group membership sync.
- pgvector embeddings, semantic search or semantic deduplication (Phase 7).
- AI-assisted consolidation, contradiction resolution or relationship discovery (Phase 7).
- Autonomous approval, quarantine release, merge or rewrite of approved knowledge (`ADR-009`, `09 §1`).
- DOCX/XLSX support unless the owner extends scope (`P2-OQ-7`); OCR unless the owner extends scope (`P2-OQ-3`).
- Object storage for raw bytes; projections (Markdown/R2); Redis/BullMQ.
- KMS-backed encryption of ingestion content and crypto-shredding execution (Phase 5/8).
- Production deployment, backups or PITR.
- Review UI changes beyond what the existing queue provides (Phase 3).
