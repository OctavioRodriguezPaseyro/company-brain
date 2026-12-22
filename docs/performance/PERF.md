# Performance baseline

Measured with `npm run bench` (`scripts/bench.mts`) against the disposable
PostgreSQL 17 test database, in-process Fastify inject (routing, validation and
SQL; no network stack). Corpus: 5,000 approved knowledge items with revisions;
100 measured iterations after 10 warm-up requests. Values are milliseconds.

Hardware and Docker are shared with other work, so these are relative numbers
for the same machine, not absolute claims. Run-to-run variance is high; the
search figures are consistent across runs, the single-request endpoints are not.

## Results (p50, 5,000 items)

| Endpoint | Before | After | Note |
|---|---|---|---|
| search (lexical, 20 hits) | 9,378 | 559 - 675 | ~15x faster |
| get knowledge by id | 6.7 - 12.3 | 8 - 164 (variance) | no index change needed |
| create proposal (write) | 27 - 40 | 28 - 86 (variance) | |
| approve (review + CAS) | 33 - 49 | 34 - 146 (variance) | |

"Before" was measured with the corpus correctly searchable (5% of documents
match the query) and no Phase 1 performance migrations.

## What was measured and fixed

1. **Full-text search had no index or stored vector.** `to_tsvector(...)` was
   evaluated for every revision on every query. Migration `005_search_index`
   stores it as a generated column (`doc_tsv`), indexes it with GIN, and adds
   `ix_items_current_revision` so an index hit can join back to its item.
2. **ACL helpers were evaluated per row.** `can_read_workspace()` costs
   ~0.9 ms per call; the policies call it (directly or via `can_read_revision()`)
   for every candidate row. Migration `006_acl_cache` lets the API compute the
   readable workspace set once per search and short-circuits the function on it
   (10x cheaper per call; semantics unchanged, fallback when absent).
3. **SECURITY DEFINER calls in policies are a planner black box.**
   `can_read_revision()` costs ~1.3 ms per row; the equivalent inline predicate
   costs ~10 us. Migration `007_inline_revision_policy` expresses the same
   conditions directly in the `knowledge_revisions` policy.

Search after all three: ~0.6 s for a 20-hit query over 5,000 items, versus ~9.4 s
before.

## Known remaining headroom

- The planner still prefers a sequential scan of `knowledge_items` over the GIN
  index when RLS quals are present; the query is shaped to keep the ACL set small
  (materialized full-text candidates) but a policy-aware planner hint or a
  rewritten policy is still needed for sub-100 ms search.
- `can_read_revision()` is still used by several policies (`claims`, `evidence`,
  `entity_links`, verification runs). Inlining them the same way is mechanical.
- Writes pay one ACL prime, several inserts and the hash-chained audit trigger
  (~30 ms uncontended).

## Reproduce

```sh
bash scripts/prepare-test-db.sh
npm run bench            # rebuilds the disposable database afterwards
npm run bench -- --keep  # keeps the seeded corpus for inspection
```
