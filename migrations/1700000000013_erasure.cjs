/**
 * Phase 5 forward migration: destroyed-key registry and erased-user rejection.
 *
 * Reason (charter §4.2, Phase 5 plan P5-2/P5-4):
 *   - The local KMS stub needs durable destruction state, so a destroyed key
 *     can never be used again even though the master key still exists.
 *   - Erasure must make the subject's credentials unusable. Credential rows
 *     are not mutated (reviews and tokens stay as tombstones); instead
 *     authentication refuses tokens whose USER is no longer ACTIVE.
 *
 * acceptance test: tests/integration/erasure.test.ts
 */
module.exports.up = (pgm) => {
  pgm.sql(`
    CREATE TABLE destroyed_keys (
      key_id             uuid PRIMARY KEY,
      organization_id    uuid NOT NULL REFERENCES organizations(organization_id) ON DELETE RESTRICT,
      reason             text NOT NULL,
      erasure_request_id uuid REFERENCES erasure_requests(erasure_request_id),
      destroyed_at       timestamptz NOT NULL DEFAULT now()
    );
    ALTER TABLE destroyed_keys ENABLE ROW LEVEL SECURITY;
    ALTER TABLE destroyed_keys FORCE  ROW LEVEL SECURITY;
    -- Any member may learn that a key is gone (needed by the decrypt path);
    -- only erasure-permitted roles may record a destruction.
    CREATE POLICY p_destroyed_keys_read ON destroyed_keys FOR SELECT USING (
      organization_id = current_org_id()
    );
    CREATE POLICY p_destroyed_keys_insert ON destroyed_keys FOR INSERT WITH CHECK (
      organization_id = current_org_id() AND has_permission('erase')
    );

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

module.exports.down = (pgm) => {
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
    DROP TABLE IF EXISTS destroyed_keys;
  `);
};
