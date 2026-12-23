import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { Identity } from '../db.js';
import { fail } from '../errors.js';

export interface ClaimedJob {
  jobId: string;
  kind: string;
  payload: Record<string, unknown>;
  attempts: number;
  maxAttempts: number;
  /** Id of the immutable job_runs record written when the attempt ends. */
  runId: string;
  startedAt: Date;
}

export interface EnqueueOptions {
  idempotencyKey: string;
  runAfter?: Date;
  maxAttempts?: number;
}

export interface JobHandler {
  (client: PoolClient, identity: Identity, job: ClaimedJob): Promise<void>;
}

export type JobHandlers = Map<string, JobHandler>;

/** One queue row per (organization, kind, idempotency key); replays return the existing job. */
export async function enqueueJob(
  client: PoolClient,
  identity: Identity,
  kind: string,
  payload: unknown,
  options: EnqueueOptions,
): Promise<{ jobId: string; created: boolean }> {
  const jobId = randomUUID();
  // No RETURNING: it is filtered through the SELECT policy, which an agent does
  // not pass for its own job rows. No conflict target either: an arbiter check
  // against rows hidden by RLS fails with 42501.
  const inserted = await client.query(
    `INSERT INTO jobs(job_id, organization_id, kind, payload, idempotency_key, run_after, max_attempts)
     VALUES ($1,$2,$3,$4::jsonb,$5,coalesce($6::timestamptz, now()),$7)
     ON CONFLICT DO NOTHING`,
    [jobId, identity.organizationId, kind, JSON.stringify(payload), options.idempotencyKey,
     options.runAfter ?? null, options.maxAttempts ?? 5],
  );
  if (inserted.rowCount === 1) return { jobId, created: true };
  const existing = await client.query(
    `SELECT job_id FROM jobs WHERE organization_id=$1 AND kind=$2 AND idempotency_key=$3`,
    [identity.organizationId, kind, options.idempotencyKey],
  );
  // RLS can hide another actor's job; never crash on the replay path.
  if (!existing.rows[0]) fail('CONFLICT', 'idempotency key already used');
  return { jobId: String(existing.rows[0].job_id), created: false };
}

/**
 * Claims one queued job with FOR UPDATE SKIP LOCKED and opens its run record.
 * The caller's transaction is the lease boundary: nothing is held after commit.
 */
export async function claimJob(
  client: PoolClient,
  identity: Identity,
  workerId: string,
  kinds: string[],
  leaseSeconds = 60,
): Promise<ClaimedJob | null> {
  const claimed = await client.query(
    `UPDATE jobs SET status='RUNNING', attempts=attempts+1,
            lease_owner=$1, lease_expires_at=now()+make_interval(secs=>$2)
      WHERE job_id = (
        SELECT job_id FROM jobs
         WHERE status='QUEUED' AND run_after <= now() AND kind = ANY($3)
         ORDER BY run_after, job_id
         FOR UPDATE SKIP LOCKED
         LIMIT 1
      )
      RETURNING job_id, kind, payload, attempts, max_attempts`,
    [workerId, leaseSeconds, kinds],
  );
  const row = claimed.rows[0];
  if (!row) return null;
  return {
    jobId: String(row.job_id),
    kind: String(row.kind),
    payload: row.payload as Record<string, unknown>,
    attempts: Number(row.attempts),
    maxAttempts: Number(row.max_attempts),
    runId: randomUUID(),
    startedAt: new Date(),
  };
}

/** job_runs is immutable: one row per attempt, written when the attempt ends. */
async function recordRun(
  client: PoolClient,
  identity: Identity,
  workerId: string,
  job: ClaimedJob,
  outcome: 'SUCCESS' | 'FAILURE',
  error?: string,
): Promise<void> {
  await client.query(
    `INSERT INTO job_runs(job_run_id, organization_id, job_id, attempt, lease_owner,
        started_at, finished_at, outcome, error)
     VALUES ($1,$2,$3,$4,$5,$6,now(),$7,$8)`,
    [job.runId, identity.organizationId, job.jobId, job.attempts, workerId,
     job.startedAt, outcome, error ?? null],
  );
}

export async function completeJob(
  client: PoolClient,
  identity: Identity,
  workerId: string,
  job: ClaimedJob,
): Promise<void> {
  await client.query(
    `UPDATE jobs SET status='SUCCEEDED', finished_at=now(), lease_owner=NULL, lease_expires_at=NULL
      WHERE job_id=$1 AND lease_owner=$2`,
    [job.jobId, workerId],
  );
  await recordRun(client, identity, workerId, job, 'SUCCESS');
}

export async function failJob(
  client: PoolClient,
  identity: Identity,
  workerId: string,
  job: ClaimedJob,
  error: unknown,
): Promise<{ retried: boolean }> {
  const message = (error instanceof Error ? error.message : String(error)).slice(0, 1000);
  const exhausted = job.attempts >= job.maxAttempts;
  // Exponential backoff with jitter, capped at five minutes.
  const delaySeconds = exhausted ? 0 : Math.min(300, 2 ** job.attempts) + Math.floor(Math.random() * 5);
  await client.query(
    `UPDATE jobs SET status=($1::text)::job_status, failure_class=$2, last_error=$3,
            run_after = now() + make_interval(secs=>$4),
            lease_owner=NULL, lease_expires_at=NULL,
            finished_at = CASE WHEN $1::text='FAILED' THEN now() ELSE NULL END
      WHERE job_id=$5 AND lease_owner=$6`,
    [exhausted ? 'FAILED' : 'QUEUED', exhausted ? 'TERMINAL' : 'TRANSIENT', message, delaySeconds,
     job.jobId, workerId],
  );
  await recordRun(client, identity, workerId, job, 'FAILURE', message);
  return { retried: !exhausted };
}

/** Returns expired leases to the queue (or fails them after max attempts). */
export async function reapExpiredLeases(client: PoolClient, identity: Identity): Promise<number> {
  const reaped = await client.query(
    `WITH expired AS (
       UPDATE jobs
          SET status = (CASE WHEN attempts >= max_attempts THEN 'FAILED' ELSE 'QUEUED' END)::job_status,
              failure_class = CASE WHEN attempts >= max_attempts THEN 'TERMINAL' ELSE failure_class END,
              lease_owner=NULL, lease_expires_at=NULL,
              run_after=now(),
              finished_at = CASE WHEN attempts >= max_attempts THEN now() ELSE NULL END
        WHERE organization_id=$1 AND status='RUNNING' AND lease_expires_at < now()
        RETURNING job_id, attempts
     ), runs AS (
       INSERT INTO job_runs(job_run_id, organization_id, job_id, attempt, lease_owner,
           started_at, finished_at, outcome, error)
       SELECT gen_random_uuid(), $1, job_id, attempts, 'lease-reaper', now(), now(), 'LEASE_EXPIRED', 'lease expired'
         FROM expired
       ON CONFLICT (job_id, attempt) DO NOTHING
       RETURNING 1
     )
     SELECT count(*)::int AS n FROM expired`,
    [identity.organizationId],
  );
  return Number(reaped.rows[0]?.n ?? 0);
}

/**
 * Runs exactly one job inside the caller's transaction. The savepoint keeps an
 * aborted handler statement from poisoning the bookkeeping that follows it.
 */
export async function processNextJob(
  client: PoolClient,
  identity: Identity,
  workerId: string,
  handlers: JobHandlers,
): Promise<boolean> {
  const job = await claimJob(client, identity, workerId, [...handlers.keys()]);
  if (!job) return false;
  const handler = handlers.get(job.kind)!;
  // SERVICE identities reach a PERSONAL workspace only through the job's own
  // workspace scope (CB-17). The payload is built by the enqueuer from a row it
  // already read, never from client input.
  const jobWorkspace = job.payload.workspaceId;
  if (typeof jobWorkspace === 'string'
      && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(jobWorkspace)) {
    await client.query(`SELECT set_config('app.workspace_id',$1,true)`, [jobWorkspace]);
  }
  await client.query('SAVEPOINT job_run');
  try {
    await handler(client, identity, job);
  } catch (error) {
    await client.query('ROLLBACK TO SAVEPOINT job_run');
    await failJob(client, identity, workerId, job, error);
    return true;
  }
  await client.query('RELEASE SAVEPOINT job_run');
  await completeJob(client, identity, workerId, job);
  return true;
}
