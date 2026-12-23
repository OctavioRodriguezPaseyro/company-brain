/**
 * Phase 4 forward migration: agent credentials and registry (charter item 5).
 *
 * Reason (charter §4.2):
 *   - authenticate_token() only knew api_tokens, so the agent_credentials
 *     table (with its own hash, expiry, rotation and revocation columns) could
 *     never authenticate an agent.
 *   - p_agents had no INSERT path that a new agent row could satisfy:
 *     can_read_agent(agent_id) cannot see the row being inserted.
 *
 * The AGENT branch of has_permission() and can_read_workspace() already read
 * agents, agent_credentials and access_grants, so no permission logic changes.
 *
 * acceptance test: tests/integration/agents.test.ts
 */

module.exports.up = (pgm) => {
  pgm.sql(`
    CREATE OR REPLACE FUNCTION authenticate_token(p_hash text)
      RETURNS TABLE(organization_id uuid, actor_type actor_type, actor_id uuid, scopes jsonb)
      AS $$
        SELECT * FROM (
          SELECT t.organization_id, t.actor_type, t.actor_id, t.scopes
            FROM api_tokens t
           WHERE t.token_hash = p_hash AND t.revoked_at IS NULL AND t.expires_at > now()
          UNION ALL
          SELECT c.organization_id, 'AGENT'::actor_type, c.agent_id, c.scopes
            FROM agent_credentials c
            JOIN agents a ON a.agent_id = c.agent_id
           WHERE c.token_hash = p_hash AND c.revoked_at IS NULL AND c.expires_at > now()
             AND a.status = 'ACTIVE' AND a.revoked_at IS NULL
        ) candidates
        LIMIT 1;
      $$ LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public;

    CREATE POLICY p_agents_insert ON agents FOR INSERT WITH CHECK (
      organization_id = current_org_id()
      AND current_actor_type() = 'USER'
      AND (owner_user_id = current_actor_id() OR has_permission('revoke', default_workspace_id))
    );
  `);
};

module.exports.down = (pgm) => {
  pgm.sql(`
    DROP POLICY IF EXISTS p_agents_insert ON agents;
    CREATE OR REPLACE FUNCTION authenticate_token(p_hash text)
      RETURNS TABLE(organization_id uuid, actor_type actor_type, actor_id uuid, scopes jsonb)
      AS $$
        SELECT t.organization_id, t.actor_type, t.actor_id, t.scopes
        FROM api_tokens t
        WHERE t.token_hash = p_hash AND t.revoked_at IS NULL AND t.expires_at > now();
      $$ LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public;
  `);
};
