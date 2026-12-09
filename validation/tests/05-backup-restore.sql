\set ON_ERROR_STOP on

-- Executed against the RESTORED database, not the source database.
SELECT assert_true((SELECT count(*) FROM sources)=7, 'G17 sources restored');
SELECT assert_true((SELECT count(*) FROM knowledge_items)=5, 'G17 items restored');
SELECT assert_true((SELECT count(*) FROM knowledge_revisions)=6, 'G17 revisions restored');
SELECT assert_true((SELECT count(*) FROM knowledge_evidence)=1, 'G17 evidence restored');
SELECT assert_true((SELECT count(*) FROM reviews)=2, 'G17 reviews restored');
SELECT assert_true((SELECT count(*) FROM audit_events)>=1, 'G17 audit history restored');
SELECT assert_true((SELECT count(*) FROM pg_class c
   WHERE c.relname IN ('knowledge_items','sources','reviews','audit_events')
     AND c.relrowsecurity AND c.relforcerowsecurity)=4, 'G17 RLS restored');
SELECT assert_true((SELECT current_revision_id FROM knowledge_items
   WHERE knowledge_id='e1000000-0000-4000-8000-000000000001')
   ='e1010000-0000-4000-8000-000000000001', 'G17 approval pointer restored');
SELECT 'G17 PASS: restore preserves knowledge, history, evidence and permissions' AS gate;
