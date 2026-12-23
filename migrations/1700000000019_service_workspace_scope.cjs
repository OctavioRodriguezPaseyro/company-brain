/**
 * CB-17: SERVICE identities bypassed personal isolation on sources,
 * source_revisions and entities because can_read_workspace() returned true
 * unconditionally for SERVICE. A worker could read every personal workspace.
 *
 * SERVICE keeps tenant-wide access to shared workspaces (it must process
 * ingestion and verification jobs), but a PERSONAL workspace is only readable
 * when it is the workspace of the job being processed (app.workspace_id).
 * processNextJob() sets that from the job payload, and the enqueue sites carry
 * the workspace of the row they already read.
 *
 * acceptance test: tests/integration/ac07_rls.test.ts
 */

module.exports.up = (pgm) => {
  pgm.sql(`
    CREATE OR REPLACE FUNCTION can_read_workspace(p_ws uuid) RETURNS boolean AS $$
      SELECT CASE
        WHEN is_system_hook() THEN true
        WHEN current_actor_type() = 'SERVICE' THEN
          -- Shared workspaces stay tenant-wide; personal ones need job scope.
          p_ws IS NULL OR NOT is_personal_workspace(p_ws) OR p_ws = current_workspace_id()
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

module.exports.down = (pgm) => {
  pgm.sql(`
    CREATE OR REPLACE FUNCTION can_read_workspace(p_ws uuid) RETURNS boolean AS $$
      SELECT CASE
        WHEN is_system_hook() THEN true
        WHEN current_actor_type() = 'SERVICE' THEN true  -- tenant scope still enforced by RLS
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
