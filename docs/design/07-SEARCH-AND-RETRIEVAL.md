# 07 — Search and retrieval

## 1. Principle

Retrieval is a sequence of **hard filters followed by soft ranking**. No soft signal can restore access to a record excluded by a hard filter (`INV-7`).

```
identity → organization filter → workspace/ACL filter → status filter →
temporal filter → lexical/entity candidate search → graph expansion →
score fusion → evidence assembly → response
```

## 2. Hard filters (applied before any scoring)

| Filter | Rule |
|---|---|
| Organization | `organization_id = current_org_id()` via RLS **and** explicit query predicate |
| Workspace | `can_read_workspace(workspace_id)`; personal records only for owner |
| Visibility | Only `APPROVED` items; `STALE` included by default with flag; `PROPOSED`/`QUARANTINED`/`REJECTED` only by explicit permission and query mode |
| Sharing | `sharing_state IN ('PRIVATE','APPROVED_SHARED')` only for authorized readers of that item |
| Temporal | `valid_from <= as_of` and (`valid_until IS NULL OR valid_until > as_of`). `as_of` defaults to `now()`; callers may supply an earlier date for historical queries. Expired results are flagged, not silently hidden |
| Relationships | Only `APPROVED` relationships, and both endpoints visible to the caller |
| Evidence | Only `ACTIVE` evidence returned; `REQUIRES_VERIFICATION` evidence returned with flag, never as authoritative quote |

A filter failure produces `NOT_FOUND` for a specific-ID request, never `FORBIDDEN` with existence details (`08 §9`).

## 3. Retrieval pipeline

```mermaid
flowchart TD
    A[Query + actor context] --> B[Hard ACL / status / temporal filters]
    B --> C[Lexical candidates: FTS + trigram]
    B --> D[Exact metadata / entity candidates]
    C --> E[Fuse candidate sets]
    D --> E
    E --> F[Bounded relationship expansion]
    F --> G[Rank: relevance, authority, verification, freshness, confidence, workspace, temporal]
    G --> H[Attach evidence, status, source provenance]
    H --> I[Response with citations + freshness metadata]
```

Failure behavior: FTS errors, trigram errors or model timeouts degrade to the remaining available stage; they never bypass hard filters and never return unauthorized rows. If all retrieval stages fail, return `SOURCE_UNAVAILABLE` or `INTERNAL_ERROR`, not an empty successful result.

## 4. Lexical search (MVP)

### 4.1 Full-text search

`searchable_knowledge.doc_tsv` is built from `title || content` with a language-specific regconfig mapped in the application. Unknown languages fall back to `simple`. Query text is normalized with the same canonicalization as documents.

```sql
SELECT k.knowledge_id, k.revision_id,
       ts_rank_cd(k.doc_tsv, plainto_tsquery($lang::regconfig, $q)) AS rank
FROM searchable_knowledge k
WHERE k.organization_id = current_org_id()
  AND can_read_workspace(k.workspace_id)
  AND k.status IN ('APPROVED','STALE')
  AND k.doc_tsv @@ plainto_tsquery($lang::regconfig, $q)
ORDER BY rank DESC
LIMIT $limit;
```

### 4.2 Trigram fallback

For short queries, typos and partial identifiers: `similarity(title, $q) > 0.3` using `pg_trgm`, combined with FTS results by reciprocal rank fusion. Trigram results are candidates only; they do not bypass ACL predicates.

### 4.3 Fusion

`RRF(d) = Σ over lists 1 / (60 + rank_in_list(d))`. Deduplicate by `revision_id`, keeping the highest-scoring representation.

## 5. Metadata and entity filters

Supported filters: `type`, `workspace_id`, `status`, `authority`, `language`, `valid_from`, `valid_until`, `recorded_at`, `entity_id`, `relationship_type`, `source_id`.

Entity filter resolves aliases first; an `AMBIGUOUS` result returns `VALIDATION_ERROR` with candidates (only to a caller with `curate` permission) or zero results otherwise — never a guessed entity.

## 6. Graph traversal

```sql
WITH RECURSIVE walk AS (
  SELECT r.to_kind, r.to_id, ARRAY[r.relationship_id] AS path, 1 AS depth
  FROM knowledge_relationships r
  WHERE r.organization_id = current_org_id()
    AND r.status = 'APPROVED'
    AND r.from_kind = $from_kind AND r.from_id = $from_id
    AND visible_endpoint(r.to_kind, r.to_id)
  UNION ALL
  SELECT r.to_kind, r.to_id, w.path || r.relationship_id, w.depth + 1
  FROM walk w JOIN knowledge_relationships r
    ON r.from_kind = w.to_kind AND r.from_id = w.to_id
  WHERE r.status = 'APPROVED'
    AND r.organization_id = current_org_id()
    AND w.depth < $max_depth            -- default 3, hard cap 5
    AND NOT r.relationship_id = ANY(w.path)   -- cycle suppression
    AND visible_endpoint(r.to_kind, r.to_id)
)
SELECT DISTINCT to_kind, to_id, min(depth) FROM walk GROUP BY 1,2;
```

`visible_endpoint()` applies item/entity workspace visibility at **every hop**. Without it, a public relationship to a private item leaks the private item's existence.

## 7. Ranking model

All components are normalized to `[0,1]`. Final score:

```
base = 0.40*relevance + 0.18*authority + 0.15*verification
     + 0.10*freshness + 0.05*confidence + 0.07*workspace
     + 0.05*temporal_validity
score = base * (status = 'STALE' ? 0.7 : 1.0)
            * (conflicted = true ? 0.6 : 1.0)
            * (temporal_validity < 0.2 ? 0.8 : 1.0)
```

| Dimension | Definition | Values |
|---|---|---|
| `relevance` | RRF-normalized FTS/trigram score, or entity match strength | `[0,1]` |
| `authority` | Source-derived authority | `PRIMARY_INTERNAL`=1.0, `INTERNAL_POLICY`=0.9, `INTERNAL_WORKING`=0.6, `EXTERNAL_AUTHORITATIVE`=0.7, `EXTERNAL_SECONDARY`=0.4, `CONVERSATIONAL`=0.25, `UNVERIFIED_MANUAL`=0.15 |
| `verification` | Revision verification state | `CURRENT`=1.0, `UNVERIFIED`=0.6, `DUE`=0.4, `FAILED`=0.1 |
| `freshness` | `exp(-days_since(last_verified_at OR recorded_at)/90)`; explicit expiry within 30 days → 0.2 | `(0,1]` |
| `confidence` | Extraction quality metadata, capped and calibrated | self-reported raw ×0.25; rule/human = raw; weight in total ≤0.05 |
| `workspace` | Context match | same workspace=1.0, same parent=0.7, global=0.5, other visible=0.3 |
| `temporal_validity` | Validity at query `as_of` | currently valid=1.0, unknown=0.6, future=0.3, expired=0.1 |

Confidence has a concrete, limited purpose: it is a tie-breaker within 0.05 of the total score and a review-priority input. It is returned in responses labelled `extractionQuality`, never `truthProbability`. It cannot override authority, verification or a human decision.

Stale records are returned but clearly flagged and weighted down; they are not silently hidden, because the fact that knowledge is stale is itself useful information.

## 8. Multilingual retrieval (MVP scope)

- Original language is preserved on every revision; `language` is stored and returned.
- Query language is detected; each language uses its own FTS configuration and a small, curated synonym/acronym map.
- A query may be translated for matching, but the translation is a **query-side artifact**; it is never stored as a fact or used as evidence.
- If a knowledge revision is itself a translation, it is a separate revision linked by `DERIVED_FROM`, with `structured.source_assertion = 'TRANSLATED'` and authority forced to `UNVERIFIED_MANUAL` until reviewed. It can never support an original-language fact as evidence.
- Cross-lingual semantic retrieval is Phase 7.

## 9. Response contract

```json
{
  "results": [
    {
      "knowledgeId": "uuid",
      "revisionId": "uuid",
      "type": "FACT",
      "title": "Enterprise refund policy",
      "content": "Refunds require approval...",
      "language": "en",
      "status": "APPROVED",
      "authority": "INTERNAL_POLICY",
      "verification": { "state": "CURRENT", "verifiedAt": "2026-12-01T00:00:00Z" },
      "validity": { "validFrom": "2026-01-01", "validUntil": null },
      "extractionQuality": { "value": 0.82, "source": "HEURISTIC" },
      "score": 0.87,
      "entityIds": ["uuid"],
      "evidence": [
        {
          "sourceId": "uuid",
          "sourceRevisionId": "uuid",
          "reference": "refund-policy-v3.pdf",
          "locator": { "page": 4 },
          "quote": "Refunds require approval by...",
          "status": "ACTIVE"
        }
      ],
      "conflicted": true,
      "conflicts": ["uuid"],
      "related": [{ "relationType": "DEFINED_BY", "knowledgeId": "uuid" }]
    }
  ],
  "meta": {
    "queryId": "uuid",
    "asOfValid": "2026-12-09T00:00:00Z",
    "resultCount": 12,
    "hasMore": false,
    "stagesUsed": ["fts","trigram","graph"],
    "warnings": ["2 results are STALE", "1 result is contradicted", "1 result is expired"]
  }
}
```

`meta.resultCount` counts only authorized results. No field reports how many rows were filtered out.

## 10. Vector search isolation (Phase 7 design)

### 10.1 Why RLS alone is insufficient

An approximate nearest-neighbor index with post-filtering can:

- spend its candidate budget on unauthorized rows and return fewer/zero authorized results;
- change authorized scores or top-k membership based on unauthorized vectors;
- reveal existence through counts or timing.

### 10.2 Approaches compared

| Approach | Privacy | Cost | Decision |
|---|---|---|---|
| Single global HNSW + post-filter | Weak | Low | Rejected |
| Single HNSW + pre-filter `WHERE ...` | Depends on index filter semantics; must be verified | Medium | Not trusted without tests |
| Exact scan over an explicit allowed set | Strong | Higher at large scale | **Chosen for first vector release** |
| Per-organization or per-workspace partial HNSW indexes | Strong | Index proliferation | Adopt after scale justifies it |

### 10.3 Chosen contract

```
allowed = SELECT revision_id FROM current_knowledge
          WHERE organization_id = current_org_id()
            AND can_read_workspace(workspace_id)
            AND status IN ('APPROVED','STALE')
            AND (temporal filters)

SELECT e.revision_id, e.embedding <=> $query AS distance
FROM knowledge_embeddings e
JOIN allowed a ON a.revision_id = e.revision_id   -- hard join BEFORE ORDER BY
WHERE e.organization_id = current_org_id()
ORDER BY distance
LIMIT $k;
```

Rules:

- `LIMIT` is applied only after the hard join; no over-fetch from the full index.
- Unauthorized vectors cannot enter the candidate set, influence scores, counts or `hasMore`.
- Errors use `NOT_FOUND` for specific IDs; no "hidden by permission" messages.
- Embeddings are derived artifacts; every embedding can be rebuilt from its revision.
- Tests `T-501`, `T-502` insert a near-identical unauthorized vector and assert identical top-k, scores and counts for the authorized caller.

## 11. Retrieval acceptance criteria

- [ ] No cross-tenant or cross-workspace result in any filter combination (`T-224`).
- [ ] Private notes never surface in shared-workspace search (`T-078`).
- [ ] Graph traversal applies ACL at every hop (`T-029`).
- [ ] Stale results are labelled and down-weighted, not hidden (`T-044`).
- [ ] Confidence is labelled as extraction quality and capped (`T-081`).
- [ ] Translations are marked non-authoritative (`T-082`).
- [ ] Bitemporal queries return both historical belief and current knowledge (`T-056`).
- [ ] Unauthorized vectors cannot influence candidates or scores (`T-502`).

## 12. Result-card status contract

Result cards MUST render two independent badges:

- **Lifecycle status** — `APPROVED`, `STALE`, `SUPERSEDED` (history view only), `PROPOSED` (reviewer mode only).
- **Verification state** — `UNVERIFIED`, `CURRENT`, `DUE`, `FAILED`.

`SUPERSEDED` items are excluded from default retrieval (`07 §2`) and appear only in history/bitemporal views. `REFUTED` is a reviewed outcome, distinct from `REJECTED` and `STALE`, rendered as a third badge with the copy "Refuted by review".
