/**
 * Phase 1 forward migration: relationship policies (charter item 7).
 *
 * Reason (charter §4.2): p_relationships used can_read_target('RELATIONSHIP', id),
 * whose endpoint cases fall through to has_permission('audit') for the
 * endpoint kinds the table actually stores (KNOWLEDGE, ENTITY). Normal
 * reviewers could therefore never read a relationship, and no INSERT was
 * possible at all (the row is invisible to its own WITH CHECK).
 *
 * This migration states the intended rule directly: both endpoints must be
 * readable by the caller. Reads and inserts use the same predicate.
 *
 * acceptance test: tests/integration/relationships.test.ts
 */

const ENDPOINT_READABLE = (kindColumn, idColumn) => `
  CASE ${kindColumn}
    WHEN 'KNOWLEDGE' THEN EXISTS (
      SELECT 1 FROM knowledge_items i
      WHERE i.knowledge_id = knowledge_relationships.${idColumn}
        AND i.organization_id = current_org_id()
        AND can_read_workspace(i.workspace_id))
    WHEN 'ENTITY' THEN EXISTS (
      SELECT 1 FROM entities e
      WHERE e.entity_id = knowledge_relationships.${idColumn}
        AND e.organization_id = current_org_id()
        AND (e.workspace_id IS NULL OR can_read_workspace(e.workspace_id)))
    ELSE false
  END`;

module.exports.up = (pgm) => {
  pgm.sql(`
    DROP POLICY p_relationships ON knowledge_relationships;
    CREATE POLICY p_relationships ON knowledge_relationships USING (
      organization_id = current_org_id()
      AND ${ENDPOINT_READABLE('from_kind', 'from_id')}
      AND ${ENDPOINT_READABLE('to_kind', 'to_id')}
    );
    CREATE POLICY p_relationships_insert ON knowledge_relationships FOR INSERT WITH CHECK (
      organization_id = current_org_id()
      AND created_by_type = current_actor_type()
      AND created_by_id = current_actor_id()
      AND ${ENDPOINT_READABLE('from_kind', 'from_id')}
      AND ${ENDPOINT_READABLE('to_kind', 'to_id')}
    );
  `);
};

module.exports.down = (pgm) => {
  pgm.sql(`
    DROP POLICY IF EXISTS p_relationships_insert ON knowledge_relationships;
    DROP POLICY IF EXISTS p_relationships ON knowledge_relationships;
    CREATE POLICY p_relationships ON knowledge_relationships USING (
      organization_id = current_org_id() AND can_read_target('RELATIONSHIP', relationship_id));
  `);
};
