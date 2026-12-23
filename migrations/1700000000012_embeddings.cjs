/**
 * Phase 7 forward migration: knowledge_embeddings (charter §1.11? no: Phase 7 plan P7-2).
 *
 * Reason (charter §4.2): the baseline schema reserves knowledge_embeddings but
 * deliberately does not create it in the MVP (03 §10). Semantic retrieval needs
 * the table, RLS and pgvector. No ANN index is created: ADR-008 requires an
 * exact scan over the authorized set until the isolation tests pass.
 *
 * acceptance test: tests/integration/embeddings.test.ts
 */
module.exports.up = (pgm) => {
  pgm.sql(`
    CREATE EXTENSION IF NOT EXISTS vector;

    CREATE TABLE knowledge_embeddings (
      embedding_id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      organization_id   uuid NOT NULL REFERENCES organizations(organization_id),
      workspace_id      uuid NOT NULL REFERENCES workspaces(workspace_id),
      revision_id       uuid NOT NULL REFERENCES knowledge_revisions(revision_id),
      model             text NOT NULL,
      embedding         vector(1536) NOT NULL,
      created_at        timestamptz NOT NULL DEFAULT now(),
      UNIQUE (revision_id, model)
    );
    ALTER TABLE knowledge_embeddings ENABLE ROW LEVEL SECURITY;
    ALTER TABLE knowledge_embeddings FORCE  ROW LEVEL SECURITY;
    CREATE POLICY p_embeddings ON knowledge_embeddings USING (
      organization_id = current_org_id() AND can_read_workspace(workspace_id));
    -- Supports the exact scan restricted to a workspace; no ANN index (ADR-008).
    CREATE INDEX ix_embeddings_workspace ON knowledge_embeddings(workspace_id, model);
  `);
};

module.exports.down = (pgm) => {
  pgm.sql(`DROP TABLE IF EXISTS knowledge_embeddings;`);
};
