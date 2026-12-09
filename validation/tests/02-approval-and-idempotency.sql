\set ON_ERROR_STOP on

BEGIN;
SET ROLE app_runtime;
SET LOCAL app.organization_id = 'aaaaaaaa-0000-4000-8000-000000000001';
SET LOCAL app.actor_type = 'USER';
SET LOCAL app.actor_id = '30000000-0000-4000-8000-000000000001';
SET LOCAL app.workspace_id = 'a1000000-0000-4000-8000-000000000001';
SET LOCAL app.request_id = '00000000-0000-4000-8000-000000000201';

-- G7: approval applies only to exact hash/revision
SELECT assert_true(approval_applicable((SELECT review_id FROM reviews
  WHERE revision_id='e1010000-0000-4000-8000-000000000001' AND decision='APPROVE' LIMIT 1)),
  'G7 original approval must be applicable');

SET ROLE postgres;  -- fixture-style insert; RLS WITH CHECK cannot see a not-yet-inserted review
INSERT INTO reviews(organization_id,target_type,target_id,revision_id,content_hash,decision,reviewer_id,reviewer_role,comments)
VALUES ('aaaaaaaa-0000-4000-8000-000000000001','KNOWLEDGE_REVISION',
        'e1000000-0000-4000-8000-000000000001','e1010000-0000-4000-8000-000000000001',
        fn_test_hash('tampered'),'APPROVE','30000000-0000-4000-8000-000000000001','REVIEWER','tampered');
SET ROLE app_runtime;
SELECT assert_true(NOT approval_applicable((SELECT review_id FROM reviews WHERE content_hash=fn_test_hash('tampered') LIMIT 1)),
                   'G7 tampered-hash approval must be inapplicable');

-- G8: CAS approval succeeds once, then stale expected revision is rejected
DO $$
DECLARE v_review uuid; v_task uuid; v_result text; v_caught text;
BEGIN
  SELECT review_id INTO v_review FROM reviews
   WHERE revision_id='e1020000-0000-4000-8000-000000000001' AND decision='APPROVE' LIMIT 1;
  SELECT review_task_id INTO v_task FROM review_tasks
   WHERE revision_id='e1020000-0000-4000-8000-000000000001' AND status='CREATED' LIMIT 1;
  v_result := approve_revision('e1000000-0000-4000-8000-000000000001',
      'e1020000-0000-4000-8000-000000000001',
      'e1010000-0000-4000-8000-000000000001', v_review, v_task, 'KNOWLEDGE_REVISION');
  IF v_result <> 'APPROVED' THEN RAISE EXCEPTION 'ASSERT FAILED: G8 CAS did not approve'; END IF;

  v_caught := NULL;
  BEGIN
    PERFORM approve_revision('e1000000-0000-4000-8000-000000000001',
      'e1020000-0000-4000-8000-000000000001',
      'e1010000-0000-4000-8000-000000000001', v_review, v_task, 'KNOWLEDGE_REVISION');
  EXCEPTION WHEN OTHERS THEN v_caught := SQLERRM;
  END;
  IF v_caught IS NULL OR v_caught NOT LIKE 'STALE_REVISION%' THEN
    RAISE EXCEPTION 'ASSERT FAILED: G8 second approval should be STALE_REVISION, got %', v_caught;
  END IF;
END $$;

SELECT assert_true((SELECT current_revision_id FROM knowledge_items
   WHERE knowledge_id='e1000000-0000-4000-8000-000000000001')='e1020000-0000-4000-8000-000000000001',
   'G8 current revision must be R2');
SELECT assert_true((SELECT status FROM knowledge_revisions
   WHERE revision_id='e1010000-0000-4000-8000-000000000001')='SUPERSEDED',
   'G8 old revision must be SUPERSEDED');
SELECT 'G7/G8 PASS' AS gate;
ROLLBACK;
RESET ROLE;

-- G9: agent cannot approve, including someone else's proposal
BEGIN;
SET ROLE app_runtime;
SET LOCAL app.organization_id = 'aaaaaaaa-0000-4000-8000-000000000001';
SET LOCAL app.actor_type = 'AGENT';
SET LOCAL app.actor_id = 'a5000000-0000-4000-8000-000000000001';
SET LOCAL app.request_id = '00000000-0000-4000-8000-000000000202';
DO $$
DECLARE v_review uuid; v_task uuid; v_caught text;
BEGIN
  SELECT review_id INTO v_review FROM reviews
   WHERE revision_id='e1020000-0000-4000-8000-000000000001' AND decision='APPROVE' LIMIT 1;
  SELECT review_task_id INTO v_task FROM review_tasks
   WHERE revision_id='e1020000-0000-4000-8000-000000000001' LIMIT 1;
  v_caught := NULL;
  BEGIN
    PERFORM approve_revision('e1000000-0000-4000-8000-000000000001',
      'e1020000-0000-4000-8000-000000000001',
      'e1010000-0000-4000-8000-000000000001', v_review, v_task, 'KNOWLEDGE_REVISION');
  EXCEPTION WHEN OTHERS THEN v_caught := SQLERRM;
  END;
  IF v_caught IS NULL OR v_caught NOT LIKE 'FORBIDDEN%' THEN
    RAISE EXCEPTION 'ASSERT FAILED: G9 agent approval should be FORBIDDEN, got %', v_caught;
  END IF;
END $$;
SELECT 'G9 PASS' AS gate;
ROLLBACK;
RESET ROLE;

-- G10: idempotency key scope and fingerprint conflict
BEGIN;
SET ROLE app_runtime;
SET LOCAL app.organization_id = 'aaaaaaaa-0000-4000-8000-000000000001';
SET LOCAL app.actor_type = 'USER';
SET LOCAL app.actor_id = '30000000-0000-4000-8000-000000000001';
SET LOCAL app.request_id = '00000000-0000-4000-8000-000000000203';

INSERT INTO idempotency_keys(organization_id,actor_type,actor_id,idem_key,operation,
    request_fingerprint,response_json,response_status,status,expires_at)
VALUES ('aaaaaaaa-0000-4000-8000-000000000001','USER','30000000-0000-4000-8000-000000000001',
        '11110000-0000-4000-8000-000000000001','propose_knowledge',fn_test_hash('payload-A'),
        '{"knowledgeId":"k"}',202,'COMPLETED',now()+interval '7 days');

SELECT assert_true((SELECT response_status FROM idempotency_keys
   WHERE idem_key='11110000-0000-4000-8000-000000000001')=202,
   'G10 response status must be replayable');

DO $$
DECLARE v_caught text;
BEGIN
  v_caught := NULL;
  BEGIN
    INSERT INTO idempotency_keys(organization_id,actor_type,actor_id,idem_key,operation,
        request_fingerprint,status,expires_at)
    VALUES ('aaaaaaaa-0000-4000-8000-000000000001','USER','30000000-0000-4000-8000-000000000001',
            '11110000-0000-4000-8000-000000000001','propose_knowledge',fn_test_hash('payload-B'),
            'COMPLETED',now()+interval '7 days');
  EXCEPTION WHEN OTHERS THEN v_caught := SQLERRM;
  END;
  IF v_caught IS NULL THEN RAISE EXCEPTION 'ASSERT FAILED: G10 fingerprint conflict not detected'; END IF;
END $$;
SELECT 'G10 PASS' AS gate;
ROLLBACK;
RESET ROLE;
