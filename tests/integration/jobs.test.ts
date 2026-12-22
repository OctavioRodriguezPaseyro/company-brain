import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { Identity } from '../../src/db.js';
import {
  claimJob, enqueueJob, processNextJob, reapExpiredLeases, type JobHandlers,
} from '../../src/services/jobs.js';
import { ORG_ID, admin, asCommitted, openActor } from './helpers.js';

const worker = `test-worker:${randomUUID()}`;
/** Unique per test, so leftovers from earlier runs can never be claimed. */
const uniqueKind = (base: string) => `${base}_${randomUUID().slice(0, 8)}`;
const identity = (): Identity => ({
  organizationId: ORG_ID,
  actorType: 'SERVICE',
  actorId: '00000000-0000-4000-8000-0000000000a1',
  scopes: [],
  requestId: randomUUID(),
});
const context = () => {
  const id = identity();
  return { organizationId: id.organizationId, actorType: id.actorType, actorId: id.actorId };
};

function enqueue(kind: string, key = randomUUID(), maxAttempts = 5) {
  const id = identity();
  return asCommitted(context(), (c) => enqueueJob(c, id, kind, { key }, { idempotencyKey: key, maxAttempts }));
}

describe('jobs: PostgreSQL queue (Phase 2 S2)', () => {
  it('enqueues idempotently per (organization, kind, key)', async () => {
    const key = randomUUID();
    const first = await enqueue('test_idem', key);
    const second = await enqueue('test_idem', key);
    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(second.jobId).toBe(first.jobId);
  });

  it('claims queued jobs once each and returns null when empty', async () => {
    const kind = uniqueKind('test_claim');
    await enqueue(kind);
    await enqueue(kind);
    const id = identity();
    const a = await asCommitted(context(), (c) => claimJob(c, id, worker, [kind]));
    const b = await asCommitted(context(), (c) => claimJob(c, id, worker, [kind]));
    const none = await asCommitted(context(), (c) => claimJob(c, id, worker, [kind]));
    expect(a).not.toBeNull();
    expect(b).not.toBeNull();
    expect(a!.jobId).not.toBe(b!.jobId);
    expect(none).toBeNull();
  });

  it('skips rows locked by another worker (SKIP LOCKED)', async () => {
    await enqueue('test_lock');
    await enqueue('test_lock');
    const id = identity();
    const x = await openActor(context());
    const y = await openActor(context());
    const jx = await claimJob(x.client, id, worker, ['test_lock']);
    const jy = await claimJob(y.client, id, worker, ['test_lock']);
    expect(jx).not.toBeNull();
    expect(jy).not.toBeNull();
    expect(jx!.jobId).not.toBe(jy!.jobId);
    await x.commit();
    await y.commit();
  });

  it('runs a handler and records success', async () => {
    const kind = uniqueKind('test_success');
    const job = await enqueue(kind);
    const handlers: JobHandlers = new Map([[kind, async () => {}]]);
    const id = identity();
    expect(await asCommitted(context(), (c) => processNextJob(c, id, worker, handlers))).toBe(true);
    const row = await admin.query('SELECT status FROM jobs WHERE job_id=$1', [job.jobId]);
    expect(row.rows[0].status).toBe('SUCCEEDED');
    const run = await admin.query('SELECT outcome FROM job_runs WHERE job_id=$1 ORDER BY attempt DESC LIMIT 1', [job.jobId]);
    expect(run.rows[0].outcome).toBe('SUCCESS');
  });

  it('requeues a failed handler with backoff, then fails it after max attempts', async () => {
    const kind = uniqueKind('test_fail');
    const job = await enqueue(kind, randomUUID(), 2);
    const handlers: JobHandlers = new Map([[kind, async () => { throw new Error('boom'); }]]);
    const id = identity();
    await asCommitted(context(), (c) => processNextJob(c, id, worker, handlers));
    let row = await admin.query('SELECT status, attempts, last_error, run_after > now() AS delayed FROM jobs WHERE job_id=$1', [job.jobId]);
    expect(row.rows[0]).toMatchObject({ status: 'QUEUED', attempts: 1, last_error: 'boom', delayed: true });

    // Make it immediately eligible again.
    await admin.query(`UPDATE jobs SET run_after=now() WHERE job_id=$1`, [job.jobId]);
    await asCommitted(context(), (c) => processNextJob(c, id, worker, handlers));
    row = await admin.query('SELECT status, attempts FROM jobs WHERE job_id=$1', [job.jobId]);
    expect(row.rows[0]).toMatchObject({ status: 'FAILED', attempts: 2 });
    const runs = await admin.query('SELECT outcome FROM job_runs WHERE job_id=$1 ORDER BY attempt', [job.jobId]);
    expect(runs.rows.map((r) => r.outcome)).toEqual(['FAILURE', 'FAILURE']);
  });

  it('returns expired leases to the queue', async () => {
    const kind = uniqueKind('test_reap');
    const job = await enqueue(kind);
    const id = identity();
    await asCommitted(context(), (c) => claimJob(c, id, worker, [kind]));
    await admin.query(`UPDATE jobs SET lease_expires_at = now() - interval '1 minute' WHERE job_id=$1`, [job.jobId]);
    const reaped = await asCommitted(context(), (c) => reapExpiredLeases(c, id));
    expect(reaped).toBeGreaterThanOrEqual(1);
    const row = await admin.query('SELECT status FROM jobs WHERE job_id=$1', [job.jobId]);
    expect(row.rows[0].status).toBe('QUEUED');
  });

  it('keeps the transaction healthy after a handler error (savepoint)', async () => {
    const kind = uniqueKind('test_fail');
    const job = await enqueue(kind);
    const handlers: JobHandlers = new Map([[kind, async () => { throw new Error('handled'); }]]);
    const id = identity();
    const result = await asCommitted(context(), async (c) => {
      const ran = await processNextJob(c, id, worker, handlers);
      const stillUsable = await c.query('SELECT 1 AS ok');
      return { ran, stillUsable: stillUsable.rows[0].ok };
    });
    expect(result).toEqual({ ran: true, stillUsable: 1 });
    const row = await admin.query('SELECT status, attempts FROM jobs WHERE job_id=$1', [job.jobId]);
    expect(row.rows[0].status).toBe('QUEUED');
  });
});
