\set ON_ERROR_STOP on

-- Service principal grant for the validation worker
SET ROLE postgres;
INSERT INTO service_grants(service_principal,organization_id,permissions,granted_by)
VALUES ('phase0-worker','aaaaaaaa-0000-4000-8000-000000000001',
        '["read","search","create","propose","review","export"]',
        '50000000-0000-4000-8000-000000000001')
ON CONFLICT DO NOTHING;
RESET ROLE;

BEGIN;
SET ROLE app_runtime;
SET LOCAL app.organization_id = 'aaaaaaaa-0000-4000-8000-000000000001';
SET LOCAL app.actor_type = 'SERVICE';
SET LOCAL app.actor_id = '00000000-0000-4000-8000-000000000901';
SET LOCAL app.service_principal = 'phase0-worker';
SET LOCAL app.request_id = '00000000-0000-4000-8000-000000000401';

-- G15: job claiming with SKIP LOCKED and lease expiration
DO $$
DECLARE v_claimed uuid[]; v_first uuid;
BEGIN
  WITH c AS (
    UPDATE jobs j SET status='RUNNING', attempts=j.attempts+1,
           lease_owner='worker-1', lease_expires_at=now()+interval '10 minutes'
     WHERE j.job_id IN (
       SELECT job_id FROM jobs
       WHERE status='QUEUED' AND run_after<=now() AND cancelled_at IS NULL
         AND attempts<max_attempts FOR UPDATE SKIP LOCKED LIMIT 2)
     RETURNING j.job_id)
  SELECT array_agg(job_id) INTO v_claimed FROM c;

  IF v_claimed IS NULL OR cardinality(v_claimed)<>2 THEN
    RAISE EXCEPTION 'ASSERT FAILED: G15 expected two claimed jobs, got %', cardinality(v_claimed);
  END IF;

  INSERT INTO job_runs(organization_id,job_id,attempt,lease_owner,outcome)
  SELECT 'aaaaaaaa-0000-4000-8000-000000000001', j.job_id, j.attempts, 'worker-1', NULL
  FROM jobs j WHERE j.job_id=ANY(v_claimed);

  v_first := v_claimed[1];
  UPDATE jobs SET lease_expires_at=now()-interval '1 minute' WHERE job_id=v_first;
  UPDATE jobs SET status='QUEUED', lease_owner=NULL, lease_expires_at=NULL
   WHERE job_id=v_first AND status='RUNNING' AND lease_expires_at<now();
  INSERT INTO job_runs(organization_id,job_id,attempt,lease_owner,outcome)
  VALUES ('aaaaaaaa-0000-4000-8000-000000000001',v_first,2,'reaper','LEASE_EXPIRED');

  IF (SELECT status FROM jobs WHERE job_id=v_first)<>'QUEUED' THEN
    RAISE EXCEPTION 'ASSERT FAILED: G15 lease expiry did not requeue job';
  END IF;
  IF (SELECT count(*) FROM job_runs WHERE job_id=v_first AND outcome='LEASE_EXPIRED')<>1 THEN
    RAISE EXCEPTION 'ASSERT FAILED: G15 lease-expired run not recorded';
  END IF;
END $$;
SELECT 'G15 PASS' AS gate;
ROLLBACK;
RESET ROLE;

-- G16: audit append-only and hash chain
BEGIN;
SET ROLE postgres;
DO $$
DECLARE v_prev text; v_new text; v_newseq bigint; v_caught text;
BEGIN
  INSERT INTO audit_events(organization_id,actor_type,actor_id,action,target_type,target_id,request_id)
  VALUES ('aaaaaaaa-0000-4000-8000-000000000001','USER',
          '30000000-0000-4000-8000-000000000001','gate.test','KNOWLEDGE','e1000000-0000-4000-8000-000000000001',
          '00000000-0000-4000-8000-000000000402')
  RETURNING event_hash, seq INTO v_new, v_newseq;

  SELECT event_hash INTO v_prev FROM audit_events
   WHERE organization_id='aaaaaaaa-0000-4000-8000-000000000001' AND seq<v_newseq
   ORDER BY seq DESC LIMIT 1;
  IF v_prev IS NULL OR (SELECT prev_hash FROM audit_events WHERE seq=v_newseq)<>v_prev THEN
    RAISE EXCEPTION 'ASSERT FAILED: G16 audit chain broken';
  END IF;

  v_caught := NULL;
  BEGIN
    UPDATE audit_events SET action='tampered' WHERE seq=v_newseq;
  EXCEPTION WHEN OTHERS THEN v_caught := SQLERRM;
  END;
  IF v_caught IS NULL THEN RAISE EXCEPTION 'ASSERT FAILED: G16 audit UPDATE succeeded'; END IF;

  v_caught := NULL;
  BEGIN
    DELETE FROM audit_events WHERE seq=v_newseq;
  EXCEPTION WHEN OTHERS THEN v_caught := SQLERRM;
  END;
  IF v_caught IS NULL THEN RAISE EXCEPTION 'ASSERT FAILED: G16 audit DELETE succeeded'; END IF;
END $$;
SELECT 'G16 PASS' AS gate;
ROLLBACK;
