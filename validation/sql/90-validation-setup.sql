-- Validation-only setup. Not application code, not a migration.
-- Creates a least-privilege runtime role and enables RLS on every tenant table.

DROP ROLE IF EXISTS app_runtime;
DROP ROLE IF EXISTS app_migrate;
CREATE ROLE app_migrate NOLOGIN;
CREATE ROLE app_runtime NOLOGIN;
GRANT app_runtime TO postgres;

-- Login role inheriting app_runtime, used for the transaction-pooler test.
DROP ROLE IF EXISTS cb_login;
CREATE ROLE cb_login LOGIN PASSWORD 'phase0';
GRANT app_runtime TO cb_login;

GRANT USAGE ON SCHEMA public TO app_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO app_runtime;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO app_runtime;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO app_runtime;

-- The design document emits ENABLE/FORCE only for organizations and audit_events;
-- every other tenant table needs it. This is a Phase 0 finding (DEF-P0-001).
-- RLS enablement is now part of the canonical schema artifact (P0-001).

CREATE OR REPLACE FUNCTION assert_true(p_cond boolean, p_msg text) RETURNS void AS $$
BEGIN
  IF p_cond IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'ASSERT FAILED: %', p_msg;
  END IF;
END $$ LANGUAGE plpgsql;

-- Implements 04 §9.1 applicability on the validation database.
CREATE OR REPLACE FUNCTION approval_applicable(p_review uuid) RETURNS boolean AS $$
  SELECT EXISTS (
    SELECT 1 FROM reviews r
    JOIN knowledge_revisions rev ON rev.revision_id = r.revision_id
    WHERE r.review_id = p_review
      AND r.decision = 'APPROVE'
      AND r.revision_id = rev.revision_id
      AND r.content_hash = rev.content_hash
      AND r.hash_algorithm = rev.hash_algorithm
      AND r.canonicalization_version = rev.canonicalization_version
  );
$$ LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public;
