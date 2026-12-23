/**
 * Phase 2/5 forward migration: evidence and entity-link immutability (audit CB-08).
 *
 * Reason (charter §4.2): knowledge_evidence had no mutation guard, so any actor
 * with SQL access could alter or delete the proof behind an approved revision
 * without changing its content hash. Entity links were equally unprotected.
 * Status transitions remain possible (REQUIRES_VERIFICATION on source change).
 *
 * The broader "ALL policies allow UPDATE/DELETE" concern is recorded as
 * remaining work: it needs per-command policies across the whole schema.
 *
 * acceptance test: tests/integration/immutability.test.ts
 */
module.exports.up = (pgm) => {
  pgm.sql(`
    CREATE TRIGGER trg_evidence_immutable BEFORE UPDATE OR DELETE ON knowledge_evidence
      FOR EACH ROW EXECUTE FUNCTION guard_immutable_columns(
        'revision_id','source_revision_id','locator','quote','quote_hash',
        'quote_ciphertext','wrapped_dek','key_id','extraction_method',
        'extraction_provider','extraction_model','pipeline_version','confidence','recorded_at');

    CREATE TRIGGER trg_entity_link_immutable BEFORE UPDATE OR DELETE ON knowledge_entity_links
      FOR EACH ROW EXECUTE FUNCTION forbid_all_mutations();
  `);
};

module.exports.down = (pgm) => {
  pgm.sql(`
    DROP TRIGGER IF EXISTS trg_evidence_immutable ON knowledge_evidence;
    DROP TRIGGER IF EXISTS trg_entity_link_immutable ON knowledge_entity_links;
  `);
};
