/**
 * Phase 1 forward migration: request-scoped ACL cache (charter item 5, AC-7, AC-10).
 *
 * Reason (charter §4.2): the baseline RLS policies call can_read_workspace()
 * (and through it can_read_revision(), is_org_member()) once per candidate row.
 * On a 5,000-row corpus that costs seconds per query and dominates retrieval
 * latency, because a SECURITY DEFINER function is a planner black box.
 *
 * The API now computes the readable-workspace set ONCE per transaction
 * (src/db.ts, from this same function) and stores it in a transaction-local
 * setting. This migration makes the function short-circuit on that cache.
 * Semantics are unchanged:
 *   - the cache can only contain workspaces for which this function returned
 *     true in the same transaction and identity context;
 *   - when the setting is absent (direct SQL, other clients) the original
 *     authoritative check runs unchanged;
 *   - the cache is request-scoped, so a visibility change is seen by the next
 *     request, exactly like the rest of the transaction snapshot.
 * The setting is asserted by the trusted application runtime, the same trust
 * boundary as app.actor_id (accepted finding P0-011, docs/design/05 §3.6).
 *
 * Measured effect: docs/performance/PERF.md
 * acceptance test: tests/integration/ac07_rls.test.ts, ac10_search.test.ts
 */

module.exports.up = (pgm) => {
  pgm.sql(`
    CREATE OR REPLACE FUNCTION can_read_workspace(p_ws uuid) RETURNS boolean AS $$
      SELECT CASE
        WHEN is_system_hook() THEN true
        WHEN current_actor_type() = 'SERVICE' THEN true  -- tenant scope still enforced by RLS
        WHEN p_ws IS NULL THEN false
        -- Request-scoped cache; unknown values fall through to the check below.
        WHEN p_ws = ANY(string_to_array(nullif(current_setting('app.readable_workspaces', true), ''), ',')::uuid[]) THEN true
        ELSE EXISTS (
          SELECT 1 FROM workspaces w
          WHERE w.workspace_id = p_ws
            AND w.organization_id = current_org_id()
            AND (
                 (w.visibility = 'ORGANIZATION' AND is_org_member(w.organization_id))
              OR (w.visibility = 'WORKSPACE' AND EXISTS (
                    SELECT 1 FROM workspace_members wm
                    WHERE wm.workspace_id = p_ws AND wm.user_id = current_actor_id()
                      AND wm.revoked_at IS NULL))
              OR (w.kind = 'PERSONAL' AND w.owner_user_id = current_actor_id())
              OR (current_actor_type() = 'AGENT' AND EXISTS (
                    SELECT 1 FROM access_grants g
                    WHERE g.agent_id = current_actor_id() AND g.workspace_id = p_ws
                      AND g.revoked_at IS NULL AND (g.expires_at IS NULL OR g.expires_at > now())))
            )
        )
      END;
    $$ LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public;
  `);
};

module.exports.down = (pgm) => {
  pgm.sql(`
    CREATE OR REPLACE FUNCTION can_read_workspace(p_ws uuid) RETURNS boolean AS $$
      SELECT CASE
        WHEN is_system_hook() THEN true
        WHEN current_actor_type() = 'SERVICE' THEN true
        WHEN p_ws IS NULL THEN false
        ELSE EXISTS (
          SELECT 1 FROM workspaces w
          WHERE w.workspace_id = p_ws
            AND w.organization_id = current_org_id()
            AND (
                 (w.visibility = 'ORGANIZATION' AND is_org_member(w.organization_id))
              OR (w.visibility = 'WORKSPACE' AND EXISTS (
                    SELECT 1 FROM workspace_members wm
                    WHERE wm.workspace_id = p_ws AND wm.user_id = current_actor_id()
                      AND wm.revoked_at IS NULL))
              OR (w.kind = 'PERSONAL' AND w.owner_user_id = current_actor_id())
              OR (current_actor_type() = 'AGENT' AND EXISTS (
                    SELECT 1 FROM access_grants g
                    WHERE g.agent_id = current_actor_id() AND g.workspace_id = p_ws
                      AND g.revoked_at IS NULL AND (g.expires_at IS NULL OR g.expires_at > now())))
            )
        )
      END;
    $$ LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public;
  `);
};
