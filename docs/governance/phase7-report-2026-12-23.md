# Phase 7 status report - 2026-12-23

**Status: IN PROGRESS.** Semantic-retrieval foundation implemented (P7-1, P7-2,
P7-4); the remaining slices need a real embedding provider or evaluation data.

## 1. Executed and passed

`npx vitest run`: 32 files, 182 tests, all passing against PostgreSQL 17 with
pgvector 1.0.0. `npm run typecheck`: clean.

| Slice | What landed | Tests |
|---|---|---|
| P7-1 Provider interface | `EmbeddingProvider` contract, `DisabledEmbeddingProvider` (retrieval still works lexically, `OPS-015`), `DeterministicEmbeddingProvider` (dependency-free bag-of-words vectors for pipeline/isolation tests - never a quality claim) | `embeddings.test.ts` |
| P7-2 Embeddings table | Migration 012: `knowledge_embeddings` (design 03 §10), forced RLS on organization + readable workspace, unique `(revision_id, model)`, workspace/model index. **No ANN index** (`ADR-008`). | `ac01_migrations.test.ts` |
| P7-4 Exact semantic retrieval | `POST /v1/knowledge/semantic-search`: nearest neighbours are computed only over the authorized set (RLS before `ORDER BY`/`LIMIT`); `POST /v1/knowledge/:id/embed` stores an approved revision's vector with a `curate` permission check and upserts per model | `embeddings.test.ts` (8) |
| P7-3 Embedding jobs (partial) | `embed_revision` worker job: embeds an approved revision as SERVICE, skips sealed personal content, no-op without a provider; `EMBEDDING_PROVIDER=deterministic` for dev. Auto-enqueue on approval is an open policy decision. Worker handlers moved to `src/worker-handlers.ts` so tests run the real ones. | `embeddings.test.ts` |

Isolation evidence: an approved, embedded private personal item never appears in
another actor's results; another organization sees zero embeddings in SQL; a
different model's vectors never match.

## 2. Environment change

The disposable PostgreSQL image moved from `postgres:17-alpine` to
`pgvector/pgvector:pg17` in the local container, `docker-compose.yml` and CI.
The database was rebuilt; all tests run on the new image.

## 3. Remaining

- P7-3 embedding jobs (backfill/incremental/staleness) - an endpoint exists, no worker job yet.
- P7-5 hybrid fusion (RRF), P7-6 multilingual evaluation, P7-7 reranker,
  P7-8 golden evaluation set, P7-9 ANN decision, P7-10 AI-assisted maintenance,
  P7-11 embedding lifecycle/audit - they need a real provider (`OQ-015`, deferred)
  and a labelled evaluation set.
- A real embedding model is not bundled; the deterministic provider is explicitly
  not semantic.
