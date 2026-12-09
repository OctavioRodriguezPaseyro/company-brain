\set ON_ERROR_STOP on

BEGIN;
SET ROLE app_runtime;
SET LOCAL app.organization_id = 'aaaaaaaa-0000-4000-8000-000000000001';
SET LOCAL app.actor_type = 'USER';
SET LOCAL app.actor_id = '30000000-0000-4000-8000-000000000001';
SET LOCAL app.workspace_id = 'a1000000-0000-4000-8000-000000000001';
SET LOCAL app.request_id = '00000000-0000-4000-8000-000000000301';

-- G11: alias resolution and ambiguity
SELECT assert_true(resolve_alias('aaaaaaaa-0000-4000-8000-000000000001',
   'a1000000-0000-4000-8000-000000000001','ENT','en')='RESOLVED',
   'G11 ENT must resolve to one entity');
SELECT assert_true(resolve_alias('aaaaaaaa-0000-4000-8000-000000000001',
   'a1000000-0000-4000-8000-000000000001','ACME','en')='AMBIGUOUS',
   'G11 ACME must be ambiguous');
SELECT assert_true((SELECT count(*) FROM entity_resolution_candidates WHERE status='OPEN')=2,
   'G11 ambiguity must record two candidates');
SELECT assert_true((SELECT count(*) FROM entities WHERE status='MERGED')=0,
   'G11 ambiguity must never merge entities');
SELECT 'G11 PASS' AS gate;
ROLLBACK;
RESET ROLE;

BEGIN;
SET ROLE app_runtime;
SET LOCAL app.organization_id = 'aaaaaaaa-0000-4000-8000-000000000001';
SET LOCAL app.actor_type = 'USER';
SET LOCAL app.actor_id = '50000000-0000-4000-8000-000000000001';
SET LOCAL app.request_id = '00000000-0000-4000-8000-000000000302';

-- G12: bitemporal — historical belief vs current knowledge
SELECT assert_true((SELECT count(*) FROM knowledge_revisions kr
   JOIN knowledge_items i ON i.knowledge_id=kr.knowledge_id
   WHERE i.organization_id='aaaaaaaa-0000-4000-8000-000000000001'
     AND kr.status='APPROVED'
     AND kr.recorded_at <= '2026-02-01T00:00:00Z'
     AND (kr.superseded_at IS NULL OR kr.superseded_at > '2026-02-01T00:00:00Z')
     AND kr.title='D-42')=1, 'G12 D-42 must be believed on 2026-02-01');
SELECT assert_true((SELECT count(*) FROM knowledge_revisions kr
   JOIN knowledge_items i ON i.knowledge_id=kr.knowledge_id
   WHERE i.organization_id='aaaaaaaa-0000-4000-8000-000000000001'
     AND kr.status='APPROVED' AND kr.recorded_at <= '2026-02-01T00:00:00Z'
     AND kr.title='D-55')=0, 'G12 D-55 must not be known on 2026-02-01');
SELECT assert_true((SELECT count(*) FROM knowledge_claims c
   JOIN knowledge_revisions kr ON kr.revision_id=c.revision_id
   JOIN knowledge_items i ON i.knowledge_id=kr.knowledge_id
   WHERE i.organization_id='aaaaaaaa-0000-4000-8000-000000000001'
     AND kr.status='APPROVED' AND c.predicate='costs'
     AND c.valid_from <= '2026-02-01T00:00:00Z'
     AND (c.valid_until IS NULL OR c.valid_until > '2026-02-01T00:00:00Z')
     AND c.object_literal->>'value'='50')=1,
   'G12 current knowledge about 2026-02-01 price must be 50');
SELECT 'G12 PASS' AS gate;
ROLLBACK;
RESET ROLE;

BEGIN;
SET ROLE app_runtime;
SET LOCAL app.organization_id = 'aaaaaaaa-0000-4000-8000-000000000001';
SET LOCAL app.actor_type = 'USER';
SET LOCAL app.actor_id = '50000000-0000-4000-8000-000000000001';
SET LOCAL app.request_id = '00000000-0000-4000-8000-000000000303';

-- G13: evidence changes do not falsify approved knowledge
UPDATE knowledge_evidence SET status='REQUIRES_VERIFICATION'
 WHERE revision_id='e1010000-0000-4000-8000-000000000001';
SELECT assert_true((SELECT status FROM knowledge_items
   WHERE knowledge_id='e1000000-0000-4000-8000-000000000001')='APPROVED',
   'G13 source/evidence change must not automatically falsify knowledge');
SELECT assert_true((SELECT count(*) FROM knowledge_evidence
   WHERE status='REQUIRES_VERIFICATION')>=1, 'G13 evidence must be flagged');
SELECT 'G13 PASS' AS gate;
ROLLBACK;
RESET ROLE;

BEGIN;
SET ROLE app_runtime;
SET LOCAL app.organization_id = 'aaaaaaaa-0000-4000-8000-000000000001';
SET LOCAL app.actor_type = 'USER';
SET LOCAL app.actor_id = '10000000-0000-4000-8000-000000000001';
SET LOCAL app.workspace_id = 'a4000000-0000-4000-8000-000000000001';
SET LOCAL app.request_id = '00000000-0000-4000-8000-000000000304';

-- G14: crypto-shredding mechanics
SELECT assert_true((SELECT content_ciphertext IS NOT NULL AND wrapped_dek IS NOT NULL AND key_id IS NOT NULL
   FROM knowledge_revisions WHERE revision_id='e3010000-0000-4000-8000-000000000001'),
   'G14 personal revision must carry ciphertext, wrapped DEK and key id');
SELECT assert_true((SELECT content='[ENCRYPTED]' FROM knowledge_revisions
   WHERE revision_id='e3010000-0000-4000-8000-000000000001'),
   'G14 plaintext column must be a tombstone');
UPDATE users SET key_id=NULL WHERE user_id='10000000-0000-4000-8000-000000000001';
SELECT assert_true((SELECT content='[ENCRYPTED]' FROM knowledge_revisions
   WHERE revision_id='e3010000-0000-4000-8000-000000000001'),
   'G14 destroying key must not reveal plaintext');
SELECT assert_true((SELECT count(*) FROM knowledge_items
   WHERE workspace_id='a1000000-0000-4000-8000-000000000001')>0,
   'G14 company knowledge must survive personal erasure');
SELECT 'G14 PASS' AS gate;
ROLLBACK;
RESET ROLE;
