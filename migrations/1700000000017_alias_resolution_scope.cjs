/**
 * CB-16: resolve_alias() is SECURITY DEFINER, so it bypassed RLS and could
 * return entity IDs from workspaces the caller cannot read; it also wrote
 * unresolved aliases and candidates on behalf of any reader.
 *
 * Resolution now only considers entities the caller can read, an unreadable
 * p_workspace is ignored for scoping/candidate attribution, and both writes
 * require the same curate permission their RLS policies demand.
 *
 * acceptance test: tests/integration/entity_resolution.test.ts
 */

module.exports.up = (pgm) => {
  pgm.sql(`
    CREATE OR REPLACE FUNCTION resolve_alias(
      p_alias text, p_language text DEFAULT NULL, p_workspace uuid DEFAULT NULL
    ) RETURNS text AS $$
    DECLARE
      v_key text := encode(digest(convert_to(canonical_alias(p_alias), 'UTF8'), 'sha256'), 'hex');
      v_ids uuid[];
      v_scoped uuid[];
      v_curate boolean := has_permission('curate');
      v_workspace uuid := CASE
        WHEN p_workspace IS NOT NULL AND can_read_workspace(p_workspace) THEN p_workspace
        ELSE NULL
      END;
    BEGIN
      SELECT array_agg(DISTINCT e.entity_id) INTO v_ids
        FROM entity_aliases a JOIN entities e ON e.entity_id = a.entity_id
       WHERE a.organization_id = current_org_id()
         AND a.alias_hash = v_key AND a.status = 'ACTIVE'
         AND (a.language IS NULL OR a.language = p_language OR p_language IS NULL)
         AND (e.workspace_id IS NULL OR can_read_workspace(e.workspace_id));

      IF v_ids IS NULL OR cardinality(v_ids) = 0 THEN
        IF v_curate THEN
          INSERT INTO unresolved_aliases(organization_id, raw_alias, alias_hash)
          VALUES (current_org_id(), p_alias, v_key)
          ON CONFLICT (organization_id, alias_hash) DO UPDATE
            SET occurrences = unresolved_aliases.occurrences + 1, last_seen_at = now();
        END IF;
        RETURN 'UNRESOLVED';
      END IF;

      IF cardinality(v_ids) = 1 THEN RETURN 'RESOLVED:' || v_ids[1]::text; END IF;

      IF v_workspace IS NOT NULL THEN
        SELECT array_agg(DISTINCT e.entity_id) INTO v_scoped
          FROM entities e WHERE e.entity_id = ANY(v_ids)
            AND (e.workspace_id = v_workspace OR e.workspace_id IS NULL);
        IF v_scoped IS NOT NULL AND cardinality(v_scoped) = 1 THEN
          RETURN 'RESOLVED:' || v_scoped[1]::text;
        END IF;
      END IF;

      IF v_curate THEN
        INSERT INTO entity_resolution_candidates(organization_id, raw_alias, alias_hash,
            workspace_id, candidate_entity_id, status, created_at)
        SELECT current_org_id(), p_alias, v_key, v_workspace, e.entity_id, 'OPEN', now()
          FROM entities e WHERE e.entity_id = ANY(v_ids)
         AND NOT EXISTS (SELECT 1 FROM entity_resolution_candidates c
                         WHERE c.alias_hash = v_key AND c.candidate_entity_id = e.entity_id
                           AND c.status = 'OPEN');
      END IF;
      RETURN 'AMBIGUOUS';
    END $$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;
  `);
};

module.exports.down = (pgm) => {
  pgm.sql(`
    CREATE OR REPLACE FUNCTION resolve_alias(
      p_alias text, p_language text DEFAULT NULL, p_workspace uuid DEFAULT NULL
    ) RETURNS text AS $$
    DECLARE
      v_key text := encode(digest(convert_to(canonical_alias(p_alias), 'UTF8'), 'sha256'), 'hex');
      v_ids uuid[];
      v_scoped uuid[];
    BEGIN
      SELECT array_agg(DISTINCT e.entity_id) INTO v_ids
        FROM entity_aliases a JOIN entities e ON e.entity_id = a.entity_id
       WHERE a.organization_id = current_org_id()
         AND a.alias_hash = v_key AND a.status = 'ACTIVE'
         AND (a.language IS NULL OR a.language = p_language OR p_language IS NULL);

      IF v_ids IS NULL OR cardinality(v_ids) = 0 THEN
        INSERT INTO unresolved_aliases(organization_id, raw_alias, alias_hash)
        VALUES (current_org_id(), p_alias, v_key)
        ON CONFLICT (organization_id, alias_hash) DO UPDATE
          SET occurrences = unresolved_aliases.occurrences + 1, last_seen_at = now();
        RETURN 'UNRESOLVED';
      END IF;

      IF cardinality(v_ids) = 1 THEN RETURN 'RESOLVED:' || v_ids[1]::text; END IF;

      IF p_workspace IS NOT NULL THEN
        SELECT array_agg(DISTINCT e.entity_id) INTO v_scoped
          FROM entities e WHERE e.entity_id = ANY(v_ids)
            AND (e.workspace_id = p_workspace OR e.workspace_id IS NULL);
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
  `);
};
