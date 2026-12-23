# Embedding provider (OQ-015) and retention (OQ-011) - decision memo

Status: recommendation for the owner, December 2026. Sources cited inline;
numbers from vendor or secondary pages are marked *unverified* until we
reproduce them on our own golden set.

## 1. OQ-015 - which embedding model and how to serve it

### Constraints we already have

- Local-first and privacy-preserving: plaintext leaves the deployment only with
  owner consent (`05`, `OQ-015` recommendation).
- pgvector exact scan first, ANN only after isolation tests (`ADR-008`).
- The reserved column is `vector(1536)` (`03 §10`); pgvector indexes allow up to
  2,000 dimensions for `vector` and 4,000 for `halfvec`.
- Multilingual matters (English + Spanish now), and re-embedding the corpus is
  expensive when the model changes.

### Candidates (evidence, 2026)

| Model | Params / dims | Max tokens | Multilingual MTEB mean | Retrieval | License |
|---|---|---|---|---|---|
| **Qwen3-Embedding-0.6B** | 0.6B / 1024 (MRL 32-1024) | 32K | **64.33** | **64.64** | Apache-2.0 |
| BGE-M3 | 0.57B / 1024 + sparse + multi-vector | 8K | 59.56 | 54.60 | MIT |
| EmbeddingGemma-300m | 0.3B / 768 (MRL to 128) | 2K | 61.15 | 62.49 | Gemma terms (gated) |
| multilingual-e5-large-instruct | 0.56B / 1024 | 512 | 63.22 | - | MIT |
| Qwen3-Embedding-4B / 8B | 4B / 2560, 8B / 4096 (MRL) | 32K | 69.45 / 70.58 | 69.60 / 70.88 | Apache-2.0 |

Sources: Qwen3 and BGE-M3 figures come from the Qwen3-Embedding model card as
reproduced by <https://xerj.org/compare/qwen3-embedding-vs-embeddinggemma-vs-bge-m3>
and <https://firstgiven.com/blog/bge-m3-vs-qwen3-embedding> (self-reported by one
of the vendors - *unverified*); the multilingual leaderboard is at
<https://leaderboard.mteb.org/benchmark/MTEB-Multilingual-v2>; an independent
aggregation puts Qwen3-8B at 70.58 and BGE-M3 at 59.56
(<https://gpuwerk.com/blog/best-open-embedding-models/>).

Notes that change the decision:
- BGE-M3's MTEB row scores only its **dense** output; its sparse + ColBERT modes
  can lift long-document retrieval (MLDR dense 52.5 -> dense+sparse 64.8,
  BGE-M3 paper). TEI and Ollama serve only the dense vector
  (<https://firstgiven.com/blog/bge-m3-vs-qwen3-embedding>).
- Qwen3-Embedding expects a one-sentence English instruction on queries
  (reported +1-5%).
- MTEB rank is a weak signal for our domain: it rewards leaderboard task mix,
  not company-knowledge questions.

### Serving options

| Option | Evidence | Fit |
|---|---|---|
| **TEI** (text-embeddings-inference) | Supports batching, reranking, CPU/GPU with one HTTP contract (<https://github.com/huggingface/text-embeddings-inference/>, <https://blog.lo0.es/en/posts/serving-embeddings-rerankers-tei-production/>) | **Recommended** |
| Ollama | Easy, but batch size barely changes throughput (<https://www.bigiron.cc/guides/embedding-throughput-across-cpu-igpu-and-dgpu-in-a-homelab>) | Fine for dev only |
| Hosted API (OpenAI/Gemini/Cohere) | Fastest to start, sends plaintext out | Only with owner consent + DPA |

Hardware guidance from measurements:
- Query embedding is cheap: one short query is ~63 ms on CPU (median) - no GPU
  needed to serve queries.
- Bulk indexing is throughput-bound: a laptop GPU embeds ~30-100x faster than
  CPU. Pattern: build/re-embed the index on borrowed GPU time, serve queries on CPU.
- TEI on CPU (8 vCPU) serves BGE-M3 at roughly 200-400 requests/s
  (*unverified: secondary benchmark*).

### Recommendation

1. **Default model: Qwen3-Embedding-0.6B**, served locally by TEI. Reasons:
   Apache-2.0, 1024 dims (fits pgvector and MRL truncation), 32K context, best
   multilingual retrieval among same-size open models, CPU-friendly for queries.
2. Keep **BGE-M3** as the alternative if our golden set shows exact-term/hybrid
   retrieval wins; the provider interface already isolates this choice.
3. Before locking: build the **golden set** (100-300 labelled queries, en + es)
   and compare Qwen3-0.6B vs BGE-M3 vs lexical on our CareCo-style corpus.
   Do not choose on MTEB alone.
4. When a model is chosen, change the column to its dimension in a forward
   migration (1024 recommended) and re-embed; treat the model as near-permanent
   because switching invalidates every vector.
5. Never make a provider mandatory: lexical retrieval keeps working without one
   (`OPS-015`).

## 2. OQ-011 - retention and backups

Existing design: RPO <= 5 min, RTO <= 4 h, backups daily 30d / weekly 12w /
monthly 12m, audit >= 7 years (`OQ-011`, `NFR-009`). The erasure assessment
(`docs/legal/ERASURE-ASSESSMENT.md` §6) found that a blanket 7-year audit
retention is hard to justify: GDPR Art 5(1)(e) applies to audit metadata, and
Art 17(3)(e) only covers what is needed for legal claims. The EDPB's 2025
coordinated enforcement on erasure lists unclear retention periods as a
recurring weakness (<https://www.edpb.europa.eu/system/files/2026-02/edpb_cef-report_2025_right-to-erasure_en.pdf>).

### Recommendation (per data class, configurable)

| Data class | Default | Why |
|---|---|---|
| Audit metadata with identifiers (`actor_id`, metadata) | 6-12 months, configurable | Minimisation; security logging (`Art 32`), not a statutory 7 years |
| Event integrity data (seq, hashes, target ids) | Can outlive the personal fields | Needed to verify the chain |
| Legal/provenance records under a hold | Until the hold or statutory duty ends | `Art 17(3)(e)` |
| Database backups | 30d daily / 12w weekly / 12m monthly | Restore needs; erased keys make old backups unreadable |
| Erasure request records | Minimal fields, kept as compliance evidence | Accountability |

Implementation notes: make retention configuration per deployment, expire by
partition drop (`DROP PARTITION`) rather than row mutation (audit is immutable
by trigger), and do not hardcode 7 years. The targets remain *unproven* until
the restore/PITR drills are run at production volume.

### Measured finding: OR query parsing (2026-12-23)

`npm run eval` on the synthetic golden set showed the lexical baseline at
0.00/0.00/0.00 (recall/MRR/nDCG): `plainto_tsquery` ANDs every term, so one word
missing from the document drops the whole result.

A change to OR-with-prefix matching (words reduced to letters/digits, joined
with `|`) raised lexical to **0.67 / 0.54 / 0.57** (semantic reference:
0.83 / 0.63 / 0.68) - but it broke seven precise-behavior tests (shared words
pull in unrelated readable documents, and "no results" expectations no longer
hold). It was reverted, not shipped.

Conclusion: the right next step is a *ranked* relaxation (AND first, OR as a
lower-ranked tier, or an explicit `mode=relaxed`) measured with this harness,
not a blanket OR. The harness exists precisely to make that trade-off visible.

## 3. Owner decisions (approved 2026-12-23)

- [x] `OQ-015`: "local TEI + Qwen3-Embedding-0.6B default, golden-set comparison before locking". Approved.
- [x] `OQ-011`: per-class retention defaults (audit metadata 6-12 months configurable) instead of a blanket 7 years. Approved.
- [ ] If a hosted embedding API is ever wanted: explicit consent plus a data-processing agreement (still open).

Consequences recorded: the embeddings column dimension changes to the chosen
model's size in a forward migration when the model is locked; the golden set is
a prerequisite. Retention becomes per-deployment configuration expired by
partition drop.
