/**
 * Phase 1 forward migration: inline revision ACL policy (charter item 5, AC-7, AC-10).
 *
 * Reason (charter §4.2): p_revisions used can_read_revision(revision_id). As a
 * SECURITY DEFINER call that costs ~1.3 ms per evaluated row, while the
 * equivalent inline predicate costs ~10 us (measured, docs/performance/PERF.md).
 * Every read of a revision pays this per row.
 *
 * The policy keeps the exact conditions of can_read_revision():
 * organization match, parent item in the same organization and a readable
 * workspace, plus the request-scoped cache short-circuit from migration 006
 * (falling back to the authoritative function when the cache is absent).
 *
 * acceptance test: tests/integration/ac07_rls.test.ts
 */

module.exports.up = (pgm) => {
  pgm.sql(`
    DROP POLICY p_revisions ON knowledge_revisions;
    CREATE POLICY p_revisions ON knowledge_revisions USING (
      organization_id = current_org_id()
      AND EXISTS (
        SELECT 1 FROM knowledge_items i
        WHERE i.knowledge_id = knowledge_revisions.knowledge_id
          AND i.organization_id = current_org_id()
          AND (
            i.workspace_id = ANY(string_to_array(nullif(current_setting('app.readable_workspaces', true), ''), ',')::uuid[])
            OR can_read_workspace(i.workspace_id)
          )
      )
    );
  `);
};

module.exports.down = (pgm) => {
  pgm.sql(`
    DROP POLICY IF EXISTS p_revisions ON knowledge_revisions;
    CREATE POLICY p_revisions ON knowledge_revisions USING (
      organization_id = current_org_id() AND can_read_revision(revision_id));
  `);
};
