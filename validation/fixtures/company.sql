-- Synthetic company fixture, deterministic identifiers.
-- Validation data only; never loaded into a production database.

SET app.organization_id = 'aaaaaaaa-0000-4000-8000-000000000001';
SET app.actor_type = 'SYSTEM';
SET app.actor_id = '00000000-0000-4000-8000-000000000099';
SET app.system_hook = 'on';

INSERT INTO organizations(organization_id, slug, name) VALUES
 ('aaaaaaaa-0000-4000-8000-000000000001','acme','ACME'),
 ('bbbbbbbb-0000-4000-8000-000000000001','otherco','OtherCo');

INSERT INTO users(user_id, organization_id, email, display_name, key_id) VALUES
 ('10000000-0000-4000-8000-000000000001','aaaaaaaa-0000-4000-8000-000000000001','alice@acme.test','Alice','11110000-0000-4000-8000-000000000001'),
 ('20000000-0000-4000-8000-000000000001','aaaaaaaa-0000-4000-8000-000000000001','bob@acme.test','Bob',NULL),
 ('30000000-0000-4000-8000-000000000001','aaaaaaaa-0000-4000-8000-000000000001','carol@acme.test','Carol',NULL),
 ('40000000-0000-4000-8000-000000000001','aaaaaaaa-0000-4000-8000-000000000001','dave@acme.test','Dave',NULL),
 ('50000000-0000-4000-8000-000000000001','aaaaaaaa-0000-4000-8000-000000000001','erin@acme.test','Erin',NULL),
 ('90000000-0000-4000-8000-000000000001','bbbbbbbb-0000-4000-8000-000000000001','eve@otherco.test','Eve',NULL);

INSERT INTO organization_members(organization_id,user_id,role) VALUES
 ('aaaaaaaa-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','OWNER'),
 ('aaaaaaaa-0000-4000-8000-000000000001','50000000-0000-4000-8000-000000000001','OWNER'),
 ('aaaaaaaa-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001','REVIEWER'),
 ('aaaaaaaa-0000-4000-8000-000000000001','40000000-0000-4000-8000-000000000001','REVIEWER'),
 ('aaaaaaaa-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','MEMBER'),
 ('bbbbbbbb-0000-4000-8000-000000000001','90000000-0000-4000-8000-000000000001','OWNER');

INSERT INTO workspaces(workspace_id,organization_id,kind,slug,name,visibility,owner_user_id) VALUES
 ('a1000000-0000-4000-8000-000000000001','aaaaaaaa-0000-4000-8000-000000000001','GLOBAL','global','Global','ORGANIZATION',NULL),
 ('a2000000-0000-4000-8000-000000000001','aaaaaaaa-0000-4000-8000-000000000001','PROJECT','alpha','Project Alpha','WORKSPACE',NULL),
 ('a3000000-0000-4000-8000-000000000001','aaaaaaaa-0000-4000-8000-000000000001','PROJECT','secret','Project Secret','WORKSPACE',NULL),
 ('a4000000-0000-4000-8000-000000000001','aaaaaaaa-0000-4000-8000-000000000001','PERSONAL','alice-private','Alice Private','PRIVATE','10000000-0000-4000-8000-000000000001');

INSERT INTO workspace_members(workspace_id,organization_id,user_id,role) VALUES
 ('a2000000-0000-4000-8000-000000000001','aaaaaaaa-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','READER'),
 ('a3000000-0000-4000-8000-000000000001','aaaaaaaa-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001','REVIEWER');

INSERT INTO agents(agent_id,organization_id,name,owner_user_id,default_workspace_id) VALUES
 ('a5000000-0000-4000-8000-000000000001','aaaaaaaa-0000-4000-8000-000000000001','agent-01','10000000-0000-4000-8000-000000000001','a1000000-0000-4000-8000-000000000001');
INSERT INTO agent_credentials(organization_id,agent_id,token_prefix,token_hash,key_id,scopes,expires_at) VALUES
 ('aaaaaaaa-0000-4000-8000-000000000001','a5000000-0000-4000-8000-000000000001','cbk_phase0','fn_test_hash_stub','11110000-0000-4000-8000-000000000001','["read","search","propose"]',now()+interval '30 days');
INSERT INTO access_grants(organization_id,agent_id,workspace_id,permissions,granted_by) VALUES
 ('aaaaaaaa-0000-4000-8000-000000000001','a5000000-0000-4000-8000-000000000001','a1000000-0000-4000-8000-000000000001','["read","search","propose"]','10000000-0000-4000-8000-000000000001');

INSERT INTO sources(source_id,organization_id,workspace_id,kind,external_ref,title,default_authority,created_by_id) VALUES
 ('b1000000-0000-4000-8000-000000000001','aaaaaaaa-0000-4000-8000-000000000001','a1000000-0000-4000-8000-000000000001','WEB','pricing-v1','pricing-v1.html','INTERNAL_POLICY','50000000-0000-4000-8000-000000000001'),
 ('b1010000-0000-4000-8000-000000000001','aaaaaaaa-0000-4000-8000-000000000001','a1000000-0000-4000-8000-000000000001','WEB','pricing-v2','pricing-v2.html','INTERNAL_POLICY','50000000-0000-4000-8000-000000000001'),
 ('b1100000-0000-4000-8000-000000000001','aaaaaaaa-0000-4000-8000-000000000001','a1000000-0000-4000-8000-000000000001','DOCUMENT','dup-a','dup-a.pdf','EXTERNAL_SECONDARY','50000000-0000-4000-8000-000000000001'),
 ('b1100000-0000-4000-8000-000000000002','aaaaaaaa-0000-4000-8000-000000000001','a1000000-0000-4000-8000-000000000001','DOCUMENT','dup-b','dup-b.pdf','EXTERNAL_SECONDARY','50000000-0000-4000-8000-000000000001'),
 ('b1100000-0000-4000-8000-000000000003','aaaaaaaa-0000-4000-8000-000000000001','a1000000-0000-4000-8000-000000000001','DOCUMENT','dup-c','dup-c.pdf','EXTERNAL_SECONDARY','50000000-0000-4000-8000-000000000001'),
 ('b1200000-0000-4000-8000-000000000001','aaaaaaaa-0000-4000-8000-000000000001','a1000000-0000-4000-8000-000000000001','DOCUMENT','malicious','malicious.pdf','EXTERNAL_SECONDARY','50000000-0000-4000-8000-000000000001'),
 ('b1300000-0000-4000-8000-000000000001','aaaaaaaa-0000-4000-8000-000000000001','a4000000-0000-4000-8000-000000000001','DOCUMENT','mgmt-notes','management-notes.txt','UNVERIFIED_MANUAL','10000000-0000-4000-8000-000000000001');

INSERT INTO source_revisions(source_revision_id,organization_id,source_id,revision_number,raw_content_hash,raw_bytes,mime_type,byte_size,status) VALUES
 ('c1000000-0000-4000-8000-000000000001','aaaaaaaa-0000-4000-8000-000000000001','b1000000-0000-4000-8000-000000000001',1,fn_test_hash('pricing-v1'),'\x01','text/html',1,'CURRENT'),
 ('c1010000-0000-4000-8000-000000000001','aaaaaaaa-0000-4000-8000-000000000001','b1010000-0000-4000-8000-000000000001',1,fn_test_hash('pricing-v2'),'\x02','text/html',1,'CURRENT'),
 ('c1100000-0000-4000-8000-000000000001','aaaaaaaa-0000-4000-8000-000000000001','b1100000-0000-4000-8000-000000000001',1,fn_test_hash('dup-a'),'\x03','application/pdf',1,'CURRENT'),
 ('c1100000-0000-4000-8000-000000000002','aaaaaaaa-0000-4000-8000-000000000001','b1100000-0000-4000-8000-000000000002',1,fn_test_hash('dup-b'),'\x04','application/pdf',1,'CURRENT'),
 ('c1100000-0000-4000-8000-000000000003','aaaaaaaa-0000-4000-8000-000000000001','b1100000-0000-4000-8000-000000000003',1,fn_test_hash('dup-c'),'\x05','application/pdf',1,'CURRENT'),
 ('c1200000-0000-4000-8000-000000000001','aaaaaaaa-0000-4000-8000-000000000001','b1200000-0000-4000-8000-000000000001',1,fn_test_hash('malicious'),'\x06','application/pdf',1,'CURRENT'),
 ('c1300000-0000-4000-8000-000000000001','aaaaaaaa-0000-4000-8000-000000000001','b1300000-0000-4000-8000-000000000001',1,fn_test_hash('mgmt-notes'),'\x07','text/plain',1,'CURRENT');

INSERT INTO entities(entity_id,organization_id,workspace_id,type,canonical_name,created_by_id) VALUES
 ('d1000000-0000-4000-8000-000000000001','aaaaaaaa-0000-4000-8000-000000000001','a1000000-0000-4000-8000-000000000001','PRODUCT','ACME Product','50000000-0000-4000-8000-000000000001'),
 ('d1010000-0000-4000-8000-000000000001','aaaaaaaa-0000-4000-8000-000000000001','a1000000-0000-4000-8000-000000000001','CUSTOMER_SEGMENT','Enterprise customers','50000000-0000-4000-8000-000000000001'),
 ('d1020000-0000-4000-8000-000000000001','aaaaaaaa-0000-4000-8000-000000000001','a1000000-0000-4000-8000-000000000001','POLICY','Refund policy v3','50000000-0000-4000-8000-000000000001'),
 ('d1100000-0000-4000-8000-000000000001','aaaaaaaa-0000-4000-8000-000000000001','a2000000-0000-4000-8000-000000000001','CONCEPT','ACME concept one','50000000-0000-4000-8000-000000000001'),
 ('d1100000-0000-4000-8000-000000000002','aaaaaaaa-0000-4000-8000-000000000001','a3000000-0000-4000-8000-000000000001','CONCEPT','ACME concept two','50000000-0000-4000-8000-000000000001');

INSERT INTO entity_aliases(organization_id,entity_id,alias,alias_hash,alias_type,language,created_by_id) VALUES
 ('aaaaaaaa-0000-4000-8000-000000000001','d1000000-0000-4000-8000-000000000001','AP',fn_alias_key('AP'),'ACRONYM','en','50000000-0000-4000-8000-000000000001'),
 ('aaaaaaaa-0000-4000-8000-000000000001','d1000000-0000-4000-8000-000000000001','core-plan',fn_alias_key('core-plan'),'NAME','en','50000000-0000-4000-8000-000000000001'),
 ('aaaaaaaa-0000-4000-8000-000000000001','d1010000-0000-4000-8000-000000000001','enterprise',fn_alias_key('enterprise'),'NAME','en','50000000-0000-4000-8000-000000000001'),
 ('aaaaaaaa-0000-4000-8000-000000000001','d1010000-0000-4000-8000-000000000001','enterprise customers',fn_alias_key('enterprise customers'),'NAME','en','50000000-0000-4000-8000-000000000001'),
 ('aaaaaaaa-0000-4000-8000-000000000001','d1010000-0000-4000-8000-000000000001','ENT',fn_alias_key('ENT'),'ACRONYM','en','50000000-0000-4000-8000-000000000001'),
 ('aaaaaaaa-0000-4000-8000-000000000001','d1100000-0000-4000-8000-000000000001','ACME',fn_alias_key('ACME'),'ACRONYM','en','50000000-0000-4000-8000-000000000001'),
 ('aaaaaaaa-0000-4000-8000-000000000001','d1100000-0000-4000-8000-000000000002','ACME',fn_alias_key('ACME'),'ACRONYM','en','50000000-0000-4000-8000-000000000001');

-- Approved pricing claim R1
INSERT INTO knowledge_items(knowledge_id,organization_id,workspace_id,type,status,authority,created_by_type,created_by_id) VALUES
 ('e1000000-0000-4000-8000-000000000001','aaaaaaaa-0000-4000-8000-000000000001','a1000000-0000-4000-8000-000000000001','FACT','PROPOSED','INTERNAL_POLICY','USER','30000000-0000-4000-8000-000000000001');
INSERT INTO knowledge_revisions(revision_id,organization_id,knowledge_id,revision_number,title,content,structured,content_hash,authority,status,valid_from,created_by_type,created_by_id) VALUES
 ('e1010000-0000-4000-8000-000000000001','aaaaaaaa-0000-4000-8000-000000000001','e1000000-0000-4000-8000-000000000001',1,'Core plan price','Core plan costs USD 50','{}',fn_test_hash('pricing-v1|USD-50'),'INTERNAL_POLICY','PROPOSED','2026-01-01T00:00:00Z','USER','30000000-0000-4000-8000-000000000001');
INSERT INTO knowledge_claims(organization_id,revision_id,subject_entity_id,predicate,object_kind,object_literal,valid_from) VALUES
 ('aaaaaaaa-0000-4000-8000-000000000001','e1010000-0000-4000-8000-000000000001','d1000000-0000-4000-8000-000000000001','costs','NUMBER','{"value":50,"currency":"USD"}','2026-01-01T00:00:00Z');
INSERT INTO knowledge_evidence(organization_id,revision_id,source_revision_id,locator,quote,quote_hash,extraction_method) VALUES
 ('aaaaaaaa-0000-4000-8000-000000000001','e1010000-0000-4000-8000-000000000001','c1000000-0000-4000-8000-000000000001','{"page":1}','Core plan costs USD 50',fn_test_hash('quote-50'),'HUMAN');
INSERT INTO reviews(organization_id,target_type,target_id,revision_id,content_hash,decision,reviewer_id,reviewer_role) VALUES
 ('aaaaaaaa-0000-4000-8000-000000000001','KNOWLEDGE_REVISION','e1000000-0000-4000-8000-000000000001','e1010000-0000-4000-8000-000000000001',fn_test_hash('pricing-v1|USD-50'),'APPROVE','30000000-0000-4000-8000-000000000001','REVIEWER');
INSERT INTO review_tasks(organization_id,target_type,target_id,revision_id,content_hash,status,review_id) VALUES
 ('aaaaaaaa-0000-4000-8000-000000000001','KNOWLEDGE_REVISION','e1000000-0000-4000-8000-000000000001','e1010000-0000-4000-8000-000000000001',fn_test_hash('pricing-v1|USD-50'),'DECIDED',
  (SELECT review_id FROM reviews WHERE revision_id='e1010000-0000-4000-8000-000000000001' AND decision='APPROVE' LIMIT 1));

-- Competing pending revision R2 (USD 65)
INSERT INTO knowledge_revisions(revision_id,organization_id,knowledge_id,revision_number,title,content,structured,content_hash,authority,status,valid_from,created_by_type,created_by_id,proposal_key) VALUES
 ('e1020000-0000-4000-8000-000000000001','aaaaaaaa-0000-4000-8000-000000000001','e1000000-0000-4000-8000-000000000001',2,'Core plan price v2','Core plan costs USD 65','{}',fn_test_hash('pricing-v2|USD-65'),'INTERNAL_POLICY','PENDING_REVIEW','2026-02-01T00:00:00Z','USER','40000000-0000-4000-8000-000000000001','e1020000-0000-4000-8000-000000000001');
INSERT INTO reviews(organization_id,target_type,target_id,revision_id,content_hash,decision,reviewer_id,reviewer_role) VALUES
 ('aaaaaaaa-0000-4000-8000-000000000001','KNOWLEDGE_REVISION','e1000000-0000-4000-8000-000000000001','e1020000-0000-4000-8000-000000000001',fn_test_hash('pricing-v2|USD-65'),'APPROVE','40000000-0000-4000-8000-000000000001','REVIEWER');
INSERT INTO review_tasks(organization_id,target_type,target_id,revision_id,content_hash,status) VALUES
 ('aaaaaaaa-0000-4000-8000-000000000001','KNOWLEDGE_REVISION','e1000000-0000-4000-8000-000000000001','e1020000-0000-4000-8000-000000000001',fn_test_hash('pricing-v2|USD-65'),'CREATED'),
 ('aaaaaaaa-0000-4000-8000-000000000001','KNOWLEDGE_REVISION','e1000000-0000-4000-8000-000000000001','e1020000-0000-4000-8000-000000000001',fn_test_hash('pricing-v2|USD-65'),'ASSIGNED');

-- Promote R1 to current in a single controlled update
SET app.approval_helper='on';
UPDATE knowledge_items SET current_revision_id='e1010000-0000-4000-8000-000000000001', status='APPROVED'
 WHERE knowledge_id='e1000000-0000-4000-8000-000000000001';
UPDATE knowledge_revisions SET status='APPROVED' WHERE revision_id='e1010000-0000-4000-8000-000000000001';
SET app.approval_helper='off';

-- Agent-proposed NOTE in GLOBAL
INSERT INTO knowledge_items(knowledge_id,organization_id,workspace_id,type,status,authority,created_by_type,created_by_id) VALUES
 ('e2000000-0000-4000-8000-000000000001','aaaaaaaa-0000-4000-8000-000000000001','a1000000-0000-4000-8000-000000000001','NOTE','PROPOSED','UNVERIFIED_MANUAL','AGENT','a5000000-0000-4000-8000-000000000001');
INSERT INTO knowledge_revisions(revision_id,organization_id,knowledge_id,revision_number,title,content,structured,content_hash,authority,status,created_by_type,created_by_id,proposal_key) VALUES
 ('e2010000-0000-4000-8000-000000000001','aaaaaaaa-0000-4000-8000-000000000001','e2000000-0000-4000-8000-000000000001',1,'Invented refund rule','Agent invented a refund rule','{"tags":["unverified"],"context":"agent experiment"}',fn_test_hash('agent-note'),'UNVERIFIED_MANUAL','PROPOSED','AGENT','a5000000-0000-4000-8000-000000000001','e2010000-0000-4000-8000-000000000001');

-- Private note with crypto-shredding fields
INSERT INTO knowledge_items(knowledge_id,organization_id,workspace_id,type,status,authority,owner_user_id,sharing_state,created_by_id) VALUES
 ('e3000000-0000-4000-8000-000000000001','aaaaaaaa-0000-4000-8000-000000000001','a4000000-0000-4000-8000-000000000001','NOTE','PROPOSED','UNVERIFIED_MANUAL','10000000-0000-4000-8000-000000000001','PRIVATE','10000000-0000-4000-8000-000000000001');
INSERT INTO knowledge_revisions(revision_id,organization_id,knowledge_id,revision_number,title,content,structured,content_ciphertext,structured_ciphertext,wrapped_dek,key_id,content_hash,authority,status,created_by_id) VALUES
 ('e3010000-0000-4000-8000-000000000001','aaaaaaaa-0000-4000-8000-000000000001','e3000000-0000-4000-8000-000000000001',1,'Private management note','[ENCRYPTED]','{}','\x00c1ff','\x00c2ff','\x00c3ff','11110000-0000-4000-8000-000000000001',fn_test_hash('private-note'),'UNVERIFIED_MANUAL','APPROVED','10000000-0000-4000-8000-000000000001');
SET app.approval_helper='on';
UPDATE knowledge_items SET current_revision_id='e3010000-0000-4000-8000-000000000001',status='APPROVED'
 WHERE knowledge_id='e3000000-0000-4000-8000-000000000001';
SET app.approval_helper='off';

-- Decision supersession pair
INSERT INTO knowledge_items(knowledge_id,organization_id,workspace_id,type,status,authority,created_by_id) VALUES
 ('e4000000-0000-4000-8000-000000000001','aaaaaaaa-0000-4000-8000-000000000001','a1000000-0000-4000-8000-000000000001','DECISION','PROPOSED','INTERNAL_POLICY','50000000-0000-4000-8000-000000000001'),
 ('e4100000-0000-4000-8000-000000000001','aaaaaaaa-0000-4000-8000-000000000001','a1000000-0000-4000-8000-000000000001','DECISION','PROPOSED','INTERNAL_POLICY','50000000-0000-4000-8000-000000000001');
INSERT INTO knowledge_revisions(revision_id,organization_id,knowledge_id,revision_number,title,content,structured,content_hash,authority,status,recorded_at,created_by_id) VALUES
 ('e4010000-0000-4000-8000-000000000001','aaaaaaaa-0000-4000-8000-000000000001','e4000000-0000-4000-8000-000000000001',1,'D-42','Original decision','{}',fn_test_hash('D-42'),'INTERNAL_POLICY','APPROVED','2026-01-05T00:00:00Z','50000000-0000-4000-8000-000000000001'),
 ('e4110000-0000-4000-8000-000000000001','aaaaaaaa-0000-4000-8000-000000000001','e4100000-0000-4000-8000-000000000001',1,'D-55','Replacement decision','{}',fn_test_hash('D-55'),'INTERNAL_POLICY','APPROVED','2026-03-05T00:00:00Z','50000000-0000-4000-8000-000000000001');
SET app.approval_helper='on';
UPDATE knowledge_items SET current_revision_id='e4010000-0000-4000-8000-000000000001',status='APPROVED' WHERE knowledge_id='e4000000-0000-4000-8000-000000000001';
UPDATE knowledge_items SET current_revision_id='e4110000-0000-4000-8000-000000000001',status='APPROVED',supersedes_id='e4000000-0000-4000-8000-000000000001' WHERE knowledge_id='e4100000-0000-4000-8000-000000000001';
SET app.approval_helper='off';

INSERT INTO conflicts(organization_id,kind,status,involved_claim_ids,payload_hash,detected_by,detection_method) VALUES
 ('aaaaaaaa-0000-4000-8000-000000000001','CONTRADICTION','OPEN',
  ARRAY['11110000-0000-4000-8000-000000000001'::uuid],fn_test_hash('pricing-conflict'),'SYSTEM','RULE');

INSERT INTO verification_policies(organization_id,workspace_id,knowledge_type,category,trigger_mode,interval_days,grace_days,created_by) VALUES
 ('aaaaaaaa-0000-4000-8000-000000000001','a1000000-0000-4000-8000-000000000001','FACT','pricing','PERIODIC',7,2,'50000000-0000-4000-8000-000000000001');

INSERT INTO jobs(organization_id,kind,payload,idempotency_key,status,run_after) VALUES
 ('aaaaaaaa-0000-4000-8000-000000000001','web_fetch','{}','fixture-job-1','QUEUED',now()-interval '1 minute'),
 ('aaaaaaaa-0000-4000-8000-000000000001','web_fetch','{}','fixture-job-2','QUEUED',now()-interval '1 minute');

INSERT INTO audit_events(organization_id,actor_type,actor_id,action,target_type,target_id,after_hash,request_id) VALUES
 ('aaaaaaaa-0000-4000-8000-000000000001','SYSTEM','00000000-0000-4000-8000-000000000099','fixture.load','ORGANIZATION','aaaaaaaa-0000-4000-8000-000000000001',fn_test_hash('fixture'),gen_random_uuid());

RESET app.system_hook;
RESET app.actor_id;
RESET app.actor_type;
RESET app.organization_id;
