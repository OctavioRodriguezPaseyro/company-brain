/**
 * Phase 1 forward migration: lexical search index (charter item 11; AC-10).
 *
 * Reason (charter §4.2): the baseline schema computes
 * to_tsvector(language_to_regconfig(language), title || ' ' || content) at query
 * time with no supporting index or storage, so every search scans and
 * tokenizes all revisions. language_to_regconfig is IMMUTABLE, so the vector
 * can be a stored generated column, indexed with GIN and ranked without
 * re-tokenizing.
 *
 * ix_items_current_revision lets a full-text match join back to its item.
 *
 * Measured effect: docs/performance/PERF.md
 * acceptance test: tests/integration/ac10_search.test.ts
 */

module.exports.up = (pgm) => {
  pgm.sql(`
    ALTER TABLE knowledge_revisions ADD COLUMN doc_tsv tsvector
      GENERATED ALWAYS AS (to_tsvector(language_to_regconfig(language), title || ' ' || content)) STORED;
    CREATE INDEX ix_revisions_fts ON knowledge_revisions USING gin (doc_tsv);
    CREATE INDEX ix_items_current_revision ON knowledge_items(current_revision_id);
  `);
};

module.exports.down = (pgm) => {
  pgm.sql(`
    DROP INDEX IF EXISTS ix_revisions_fts;
    DROP INDEX IF EXISTS ix_items_current_revision;
    ALTER TABLE knowledge_revisions DROP COLUMN IF EXISTS doc_tsv;
  `);
};
