/**
 * Phase 4 forward migration: agent state is part of authentication (audit CB-02).
 *
 * Reason (charter §4.2): authenticate_token validated the USER status but not
 * the AGENT status, so a token minted for an agent kept working after the agent
 * was suspended or revoked.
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
            LEFT JOIN users u ON t.actor_type = 'USER' AND u.user_id = t.actor_id
            LEFT JOIN agents a ON t.actor_type = 'AGENT' AND a.agent_id = t.actor_id
           WHERE t.token_hash = p_hash AND t.revoked_at IS NULL AND t.expires_at > now()
             AND (t.actor_type NOT IN ('USER','AGENT')
                  OR (t.actor_type = 'USER' AND u.status = 'ACTIVE')
                  OR (t.actor_type = 'AGENT' AND a.status = 'ACTIVE' AND a.revoked_at IS NULL))
          UNION ALL
          SELECT c.organization_id, 'AGENT'::actor_type, c.agent_id, c.scopes
            FROM agent_credentials c
            JOIN agents a ON a.agent_id = c.agent_id
           WHERE c.token_hash = p_hash AND c.revoked_at IS NULL AND c.expires_at > now()
             AND a.status = 'ACTIVE' AND a.revoked_at IS NULL
        ) candidates
        LIMIT 1;
      $$ LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public;
  `);
};

module.exports.down = (pgm) => {
  pgm.sql(`
    CREATE OR REPLACE FUNCTION authenticate_token(p_hash text)
      RETURNS TABLE(organization_id uuid, actor_type actor_type, actor_id uuid, scopes jsonb)
      AS $$
        SELECT * FROM (
          SELECT t.organization_id, t.actor_type, t.actor_id, t.scopes
            FROM api_tokens t
            LEFT JOIN users u ON t.actor_type = 'USER' AND u.user_id = t.actor_id
           WHERE t.token_hash = p_hash AND t.revoked_at IS NULL AND t.expires_at > now()
             AND (t.actor_type <> 'USER' OR u.status = 'ACTIVE')
          UNION ALL
          SELECT c.organization_id, 'AGENT'::actor_type, c.agent_id, c.scopes
            FROM agent_credentials c
            JOIN agents a ON a.agent_id = c.agent_id
           WHERE c.token_hash = p_hash AND c.revoked_at IS NULL AND c.expires_at > now()
             AND a.status = 'ACTIVE' AND a.revoked_at IS NULL
        ) candidates
        LIMIT 1;
      $$ LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public;
  `);
};
