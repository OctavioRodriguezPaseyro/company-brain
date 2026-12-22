/**
 * Phase 1 defect fix (phase1-implementation.md §5).
 * The canonical schema has no credential table for human USER actors.
 * This forward migration adds it without editing the frozen baseline.
 */
module.exports.up = (pgm) => {
  pgm.sql(`
    CREATE TABLE api_tokens (
      token_id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      organization_id uuid NOT NULL REFERENCES organizations(organization_id) ON DELETE RESTRICT,
      actor_type      actor_type NOT NULL,
      actor_id        uuid NOT NULL,
      token_prefix    text NOT NULL,
      token_hash      text NOT NULL UNIQUE,
      scopes          jsonb NOT NULL DEFAULT '[]'::jsonb,
      expires_at      timestamptz NOT NULL,
      revoked_at      timestamptz,
      last_used_at    timestamptz,
      created_at      timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX ix_api_tokens_actor ON api_tokens(organization_id, actor_type, actor_id)
      WHERE revoked_at IS NULL;
    ALTER TABLE api_tokens ENABLE ROW LEVEL SECURITY;
    ALTER TABLE api_tokens FORCE  ROW LEVEL SECURITY;
    CREATE POLICY p_api_tokens ON api_tokens USING (
      organization_id = current_org_id()
      AND actor_type = current_actor_type()
      AND actor_id = current_actor_id());

    -- Authentication runs before transaction context exists. A SECURITY DEFINER
    -- lookup returns only non-revoked, unexpired tokens and nothing else.
    CREATE OR REPLACE FUNCTION authenticate_token(p_hash text)
      RETURNS TABLE(organization_id uuid, actor_type actor_type, actor_id uuid, scopes jsonb)
      AS $$
        SELECT t.organization_id, t.actor_type, t.actor_id, t.scopes
        FROM api_tokens t
        WHERE t.token_hash = p_hash AND t.revoked_at IS NULL AND t.expires_at > now();
      $$ LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public;

    -- Deterministic alias resolution under the caller's organization context.
    -- SECURITY DEFINER is required so ambiguity across workspaces is visible;
    -- the organization is still taken only from the verified transaction context.
    CREATE OR REPLACE FUNCTION resolve_alias(
      p_alias text, p_language text DEFAULT NULL, p_workspace uuid DEFAULT NULL
    ) RETURNS text AS $$
    DECLARE
      v_key text;
      v_ids uuid[];
      v_scoped uuid[];
    BEGIN
      v_key := encode(digest(convert_to(lower(btrim(p_alias)), 'UTF8'), 'sha256'), 'hex');
      SELECT array_agg(DISTINCT e.entity_id) INTO v_ids
        FROM entity_aliases a JOIN entities e ON e.entity_id = a.entity_id
       WHERE a.organization_id = current_org_id()
         AND a.alias_hash = v_key AND a.status = 'ACTIVE'
         AND (a.language IS NULL OR a.language = p_language OR p_language IS NULL);
      IF v_ids IS NULL OR cardinality(v_ids) = 0 THEN RETURN 'UNRESOLVED'; END IF;
      IF cardinality(v_ids) = 1 THEN RETURN 'RESOLVED:' || v_ids[1]::text; END IF;
      IF p_workspace IS NOT NULL THEN
        SELECT array_agg(DISTINCT e.entity_id) INTO v_scoped
          FROM entities e WHERE e.entity_id = ANY(v_ids) AND e.workspace_id = p_workspace;
        IF v_scoped IS NOT NULL AND cardinality(v_scoped) = 1 THEN
          RETURN 'RESOLVED:' || v_scoped[1]::text;
        END IF;
      END IF;
      INSERT INTO entity_resolution_candidates(organization_id, raw_alias, alias_hash,
          workspace_id, candidate_entity_id, status, created_at)
      SELECT current_org_id(), p_alias, v_key, p_workspace, e.entity_id, 'OPEN', now()
        FROM entities e WHERE e.entity_id = ANY(v_ids)
       AND NOT EXISTS (SELECT 1 FROM entity_resolution_candidates c
                       WHERE c.alias_hash = v_key AND c.candidate_entity_id = e.entity_id
                         AND c.status = 'OPEN');
      RETURN 'AMBIGUOUS';
    END $$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

    GRANT SELECT, INSERT, UPDATE, DELETE ON api_tokens TO app_runtime;
    GRANT EXECUTE ON FUNCTION authenticate_token(text) TO app_runtime;
    GRANT EXECUTE ON FUNCTION resolve_alias(text, text, uuid) TO app_runtime;
  `);
};
module.exports.down = (pgm) => {
  pgm.sql('DROP POLICY IF EXISTS p_api_tokens ON api_tokens;');
  pgm.sql('DROP FUNCTION IF EXISTS authenticate_token(text);');
  pgm.sql('DROP TABLE IF EXISTS api_tokens;');
};
