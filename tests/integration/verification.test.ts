import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { Identity } from '../../src/db.js';
import { processNextJob, type JobHandlers } from '../../src/services/jobs.js';
import { verifyRevision } from '../../src/services/verification.js';
import { GLOBAL_WS, ORG_ID, OWNER_TOKEN, admin, api, asCommitted, createApprovedItem } from './helpers.js';

const service = (): Identity => ({
  organizationId: ORG_ID, actorType: 'SERVICE', actorId: '00000000-0000-4000-8000-0000000000a1',
  scopes: [], requestId: randomUUID(),
});
const context = (id: Identity) => ({ organizationId: id.organizationId, actorType: id.actorType, actorId: id.actorId });

describe('verification engine (Phase 2 evidence checks, Phase 4 request_verification)', () => {
  it('passes when every evidence quote is found verbatim at its locator', async () => {
    const item = await createApprovedItem(OWNER_TOKEN, { type: 'FACT' });
    const id = service();
    const result = await asCommitted(context(id), (c) => verifyRevision(c, id, item.revisionId));
    expect(result.outcome).toBe('PASS');
    const revision = await admin.query('SELECT verification_state FROM knowledge_revisions WHERE revision_id=$1', [item.revisionId]);
    expect(revision.rows[0].verification_state).toBe('CURRENT');
    const run = await admin.query('SELECT outcome FROM verification_runs WHERE verification_run_id=$1', [result.verificationRunId]);
    expect(run.rows[0].outcome).toBe('PASS');
  });

  it('marks the item STALE on mismatch without clearing its approved revision', async () => {
    const item = await createApprovedItem(OWNER_TOKEN, { type: 'FACT' });
    // Evidence is immutable: add a fabricated row instead of editing the real one.
    await admin.query(
      `INSERT INTO knowledge_evidence(organization_id, revision_id, source_revision_id, locator, quote, quote_hash, extraction_method)
       SELECT organization_id, revision_id, source_revision_id, locator, 'this text is not in the source', repeat('a',64), extraction_method
         FROM knowledge_evidence WHERE revision_id=$1 LIMIT 1`,
      [item.revisionId],
    );
    const id = service();
    const result = await asCommitted(context(id), (c) => verifyRevision(c, id, item.revisionId));
    expect(result.outcome).toBe('FAIL');
    const row = await admin.query('SELECT status, current_revision_id FROM knowledge_items WHERE knowledge_id=$1', [item.knowledgeId]);
    expect(row.rows[0].status).toBe('STALE');
    expect(row.rows[0].current_revision_id).toBe(item.revisionId);
  });

  it('is INCONCLUSIVE without evidence', async () => {
    const item = await createApprovedItem(OWNER_TOKEN, { type: 'NOTE', evidence: false });
    const id = service();
    const result = await asCommitted(context(id), (c) => verifyRevision(c, id, item.revisionId));
    expect(result.outcome).toBe('INCONCLUSIVE');
  });

  it('queues verification from an agent tool call and the worker executes it', async () => {
    const item = await createApprovedItem(OWNER_TOKEN, { type: 'FACT' });
    const agent = await api('POST', '/v1/agents', OWNER_TOKEN, {
      name: `verifier ${randomUUID().slice(0, 8)}`, workspaceId: GLOBAL_WS, permissions: ['read', 'search', 'propose'],
    });
    const credential = await api('POST', `/v1/agents/${agent.body.agentId}/credentials`, OWNER_TOKEN, {});
    const res = await api('POST', '/mcp', credential.body.token, {
      jsonrpc: '2.0', id: 1, method: 'tools/call',
      params: {
        name: 'request_verification',
        arguments: { idempotencyKey: randomUUID(), knowledgeIds: [item.knowledgeId], reason: 'spot check' },
      },
    });
    const toolText = res.body.result?.content?.[0]?.text;
    expect(res.body.result?.isError, toolText).not.toBe(true);
    const jobs = JSON.parse(toolText).jobs;
    expect(jobs).toHaveLength(1);
    expect(jobs[0].knowledgeId).toBe(item.knowledgeId);

    const id = service();
    const handlers: JobHandlers = new Map([['verify_revision', async (client, identity, job) => {
      await verifyRevision(client, identity, String((job.payload as { revisionId: unknown }).revisionId));
    }]]);
    for (let i = 0; i < 25; i++) {
      const row = await admin.query('SELECT status FROM jobs WHERE job_id=$1', [jobs[0].jobId]);
      if (row.rows[0].status !== 'QUEUED') break;
      await asCommitted(context(id), (c) => processNextJob(c, id, `verification-test:${randomUUID()}`, handlers));
    }
    const job = await admin.query('SELECT status FROM jobs WHERE job_id=$1', [jobs[0].jobId]);
    expect(job.rows[0].status).toBe('SUCCEEDED');
    const runs = await admin.query('SELECT count(*)::int AS n FROM verification_runs WHERE revision_id=$1', [item.revisionId]);
    expect(runs.rows[0].n).toBeGreaterThanOrEqual(1);
  });
});
