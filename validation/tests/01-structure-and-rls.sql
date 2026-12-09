\set ON_ERROR_STOP on

-- G1: structural — every tenant table enforces RLS
DO $$
DECLARE t text; rls boolean; force boolean;
BEGIN
  FOR t IN SELECT tablename FROM pg_tables
           WHERE schemaname='public' AND tablename <> 'knowledge_embeddings'
  LOOP
    SELECT relrowsecurity, relforcerowsecurity INTO rls, force
      FROM pg_class WHERE oid = to_regclass('public.'||quote_ident(t));
    IF NOT rls OR NOT force THEN
      RAISE EXCEPTION 'ASSERT FAILED: RLS missing on %', t;
    END IF;
  END LOOP;
  RAISE NOTICE 'G1 PASS: all tenant tables have RLS enabled and forced';
END $$;

BEGIN;
SET ROLE app_runtime;
SET LOCAL app.organization_id = 'aaaaaaaa-0000-4000-8000-000000000001';
SET LOCAL app.actor_type = 'USER';
SET LOCAL app.actor_id = '30000000-0000-4000-8000-000000000001';
SET LOCAL app.workspace_id = 'a1000000-0000-4000-8000-000000000001';
SET LOCAL app.request_id = '00000000-0000-4000-8000-000000000101';

-- G2: cross-tenant rows are invisible
SELECT assert_true((SELECT count(*) FROM sources WHERE organization_id='bbbbbbbb-0000-4000-8000-000000000001')=0,
                   'G2 cross-tenant sources must be invisible');
SELECT assert_true((SELECT count(*) FROM knowledge_items WHERE organization_id='bbbbbbbb-0000-4000-8000-000000000001')=0,
                   'G2 cross-tenant knowledge must be invisible');
SELECT 'G2 PASS' AS gate;

-- G3: personal workspace invisible to another user
SELECT assert_true((SELECT count(*) FROM knowledge_items WHERE workspace_id='a4000000-0000-4000-8000-000000000001')=0,
                   'G3 personal note must be invisible to carol');
SELECT assert_true((SELECT count(*) FROM knowledge_evidence e
                    JOIN knowledge_revisions r ON r.revision_id=e.revision_id
                    JOIN knowledge_items i ON i.knowledge_id=r.knowledge_id
                    WHERE i.workspace_id='a4000000-0000-4000-8000-000000000001')=0,
                   'G3 personal evidence must be invisible');

-- G4: SQL-injection string in a query parameter cannot cross the boundary
SELECT assert_true((SELECT count(*) FROM searchable_knowledge
                    WHERE doc_tsv @@ plainto_tsquery('english', $$' OR 1=1 --$$)
                    AND organization_id='bbbbbbbb-0000-4000-8000-000000000001')=0,
                   'G4 injection string must not cross tenants');
SELECT 'G3/G4 PASS' AS gate;
ROLLBACK;
RESET ROLE;

BEGIN;
SET ROLE app_runtime;
SET LOCAL app.organization_id = 'aaaaaaaa-0000-4000-8000-000000000001';
SET LOCAL app.actor_type = 'USER';
SET LOCAL app.actor_id = '10000000-0000-4000-8000-000000000001';
SET LOCAL app.workspace_id = 'a4000000-0000-4000-8000-000000000001';
SET LOCAL app.request_id = '00000000-0000-4000-8000-000000000102';
SELECT assert_true((SELECT count(*) FROM knowledge_items
                    WHERE knowledge_id='e3000000-0000-4000-8000-000000000001')=1,
                   'G5 owner must see own personal note');
SELECT 'G5 PASS: owner sees personal note' AS gate;
ROLLBACK;
RESET ROLE;

BEGIN;
SET ROLE app_runtime;
SET LOCAL app.organization_id = 'aaaaaaaa-0000-4000-8000-000000000001';
SET LOCAL app.actor_type = 'SYSTEM';           -- forged: no system_hook
SET LOCAL app.actor_id = '10000000-0000-4000-8000-000000000001';
SET LOCAL app.request_id = '00000000-0000-4000-8000-000000000103';
SELECT assert_true(is_system_hook() = false, 'G6 forged SYSTEM must not be trusted');
SELECT assert_true(has_permission('approve') = false, 'G6 forged SYSTEM must not approve');
SELECT assert_true((SELECT count(*) FROM knowledge_items WHERE owner_user_id IS DISTINCT FROM '10000000-0000-4000-8000-000000000001')=0,
                   'G6 forged SYSTEM must not read other users items');
SELECT 'G6 PASS: forged SYSTEM context denied' AS gate;
ROLLBACK;
RESET ROLE;
