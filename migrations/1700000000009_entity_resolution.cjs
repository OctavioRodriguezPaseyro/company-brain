/**
 * Phase 2 forward migration: canonical alias resolution (02 §5.5).
 *
 * Reason (charter §4.2): the baseline resolve_alias() compared aliases with
 * lower(btrim()) only (no NFC, no whitespace collapse), scoped ambiguity by
 * exact workspace (hiding GLOBAL entities), and never recorded unresolved
 * alias occurrences. The pseudocode in 02 §5.5 is normative.
 *
 * acceptance test: tests/integration/entity_resolution.test.ts
 */

module.exports.up = (pgm) => {
  pgm.sql(`
    CREATE OR REPLACE FUNCTION canonical_alias(p_raw text) RETURNS text AS $$
      SELECT regexp_replace(lower(btrim(normalize(p_raw, NFC))), '\\s+', ' ', 'g');
    $$ LANGUAGE sql IMMUTABLE;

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

    -- Aliases created under the old canonicalization must keep resolving.
    UPDATE entity_aliases
       SET alias_hash = encode(digest(convert_to(canonical_alias(alias), 'UTF8'), 'sha256'), 'hex');
  `);
};

module.exports.down = (pgm) => {
  pgm.sql(`
    UPDATE entity_aliases
       SET alias_hash = encode(digest(convert_to(lower(btrim(alias)), 'UTF8'), 'sha256'), 'hex');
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
    DROP FUNCTION IF EXISTS canonical_alias(text);
  `);
};
