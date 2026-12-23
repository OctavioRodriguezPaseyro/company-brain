/**
 * Phase 4 forward migration: agent-side conflict reporting and loop detection
 * (charter item 5, 08 §8.3).
 *
 * Reason (charter §4.2):
 *   - p_conflicts only allowed actors with the 'review' permission to insert or
 *     read, but reporting a conflict is a proposal-side agent action (08 §4.11)
 *     and the duplicate check must see the reporter's own conflicts.
 *   - loop detection reads the actor's own tool audit events, which p_audit
 *     hides from non-audit roles.
 *
 * Every added policy is scoped to rows attributed to the verified actor.
 *
 * acceptance test: tests/integration/mcp_write.test.ts
 */
module.exports.up = (pgm) => {
  pgm.sql(`
    CREATE POLICY p_conflicts_insert ON conflicts FOR INSERT WITH CHECK (
      organization_id = current_org_id()
      AND detected_by = current_actor_type()
      AND detected_by_id = current_actor_id()
      AND (
        has_permission('review', NULL)
        OR (current_actor_type() = 'AGENT' AND EXISTS (
          SELECT 1 FROM access_grants g
           WHERE g.agent_id = current_actor_id() AND g.revoked_at IS NULL
             AND (g.expires_at IS NULL OR g.expires_at > now())
             AND g.permissions ? 'propose'))
      )
    );

    CREATE POLICY p_conflicts_own ON conflicts FOR SELECT USING (
      organization_id = current_org_id() AND detected_by_id = current_actor_id()
    );

    CREATE POLICY p_audit_own ON audit_events FOR SELECT USING (
      organization_id = current_org_id()
      AND actor_id = current_actor_id()
      AND actor_type = current_actor_type()
    );
  `);
};

module.exports.down = (pgm) => {
  pgm.sql(`
    DROP POLICY IF EXISTS p_conflicts_insert ON conflicts;
    DROP POLICY IF EXISTS p_conflicts_own ON conflicts;
    DROP POLICY IF EXISTS p_audit_own ON audit_events;
  `);
};
