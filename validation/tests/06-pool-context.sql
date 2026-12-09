\set ON_ERROR_STOP on
BEGIN;
SET LOCAL app.organization_id = :'v_org';
SET LOCAL app.actor_type = 'USER';
SET LOCAL app.actor_id = :'v_actor';
SET LOCAL app.request_id = '00000000-0000-4000-8000-000000000601';
SELECT assert_true((SELECT count(*) FROM sources) = :v_expected,
                   'PGPOOL isolation: wrong source count for ' || :'v_org');
SELECT assert_true((SELECT count(*) FROM knowledge_items
                    WHERE organization_id <> current_org_id()) = 0,
                   'PGPOOL isolation: foreign knowledge visible');
COMMIT;
