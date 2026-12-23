/**
 * Correlation bug in two RLS policies: inside the policy subquery the
 * unqualified column bound to the inner table, so `s.source_id = source_id`
 * became `s.source_id = s.source_id` and `e.entity_id = entity_id` became
 * `e.entity_id = e.entity_id`. Both predicates were always true, which made
 * every source revision and every entity alias in the organization visible to
 * any actor able to read a single source or entity -- including rows of other
 * workspaces, and personal rows for actors who cannot read that workspace.
 *
 * Qualifying the outer table restores the intended per-row check.
 *
 * acceptance test: tests/integration/ac07_rls.test.ts
 */

module.exports.up = (pgm) => {
  pgm.sql(`
    DROP POLICY p_source_revs ON source_revisions;
    CREATE POLICY p_source_revs ON source_revisions USING (
      organization_id = current_org_id() AND EXISTS (
        SELECT 1 FROM sources s WHERE s.source_id = source_revisions.source_id
          AND s.organization_id = current_org_id() AND can_read_workspace(s.workspace_id)));

    DROP POLICY p_aliases ON entity_aliases;
    CREATE POLICY p_aliases ON entity_aliases USING (
      organization_id = current_org_id() AND EXISTS (
        SELECT 1 FROM entities e WHERE e.entity_id = entity_aliases.entity_id
          AND e.organization_id = current_org_id()
          AND (e.workspace_id IS NULL OR can_read_workspace(e.workspace_id))));
  `);
};

module.exports.down = (pgm) => {
  pgm.sql(`
    DROP POLICY p_source_revs ON source_revisions;
    CREATE POLICY p_source_revs ON source_revisions USING (
      organization_id = current_org_id() AND EXISTS (
        SELECT 1 FROM sources s WHERE s.source_id = source_id
          AND s.organization_id = current_org_id() AND can_read_workspace(s.workspace_id)));

    DROP POLICY p_aliases ON entity_aliases;
    CREATE POLICY p_aliases ON entity_aliases USING (
      organization_id = current_org_id() AND EXISTS (
        SELECT 1 FROM entities e WHERE e.entity_id = entity_id
          AND e.organization_id = current_org_id()
          AND (e.workspace_id IS NULL OR can_read_workspace(e.workspace_id))));
  `);
};
