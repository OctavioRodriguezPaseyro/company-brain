import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { Identity } from '../../src/db.js';
import { processSource, type ProcessSourcePayload } from '../../src/ingestion/pipeline.js';
import { enqueueJob, processNextJob, type JobHandlers } from '../../src/services/jobs.js';
import { GLOBAL_WS, ORG_ID, OWNER_TOKEN, admin, asCommitted, api, contextFor, createSource } from './helpers.js';

const actor = (type: Identity['actorType']): Identity => ({
  organizationId: ORG_ID, actorType: type, actorId: '00000000-0000-4000-8000-0000000000a1',
  scopes: [], requestId: randomUUID(),
});
const context = (id: Identity) => ({ organizationId: id.organizationId, actorType: id.actorType, actorId: id.actorId });

/** Unique per run, so queued leftovers from earlier runs can never be claimed. */
const KIND = `process_source_${randomUUID().slice(0, 8)}`;
const handlers: JobHandlers = new Map([
  [KIND, async (client, identity, job) => {
    await processSource(client, identity, job.payload as unknown as ProcessSourcePayload);
  }],
]);

async function enqueueProcessSource(payload: ProcessSourcePayload): Promise<string> {
  const owner = actor('USER');
  const ctx = await contextFor(OWNER_TOKEN);
  const job = await asCommitted({ ...context(owner), actorId: ctx.actorId }, (c) =>
    enqueueJob(c, { ...owner, actorId: ctx.actorId }, KIND, payload, { idempotencyKey: randomUUID() }));
  return job.jobId;
}

async function runQueued(): Promise<boolean> {
  const service = actor('SERVICE');
  return asCommitted(context(service), (c) => processNextJob(c, service, `pipeline-test:${randomUUID()}`, handlers));
}

describe('process_source worker pipeline (Phase 2 S11 wiring)', () => {
  it('ingests and parses a manual source, recording extraction as disabled', async () => {
    const source = await createSource(OWNER_TOKEN, GLOBAL_WS);
    const jobId = await enqueueProcessSource({
      sourceId: source.sourceId, mode: 'manual', content: `Pipeline text ${randomUUID()}`,
    });
    expect(await runQueued()).toBe(true);

    const job = await admin.query('SELECT status FROM jobs WHERE job_id=$1', [jobId]);
    expect(job.rows[0].status).toBe('SUCCEEDED');
    const revisions = await admin.query('SELECT count(*)::int AS n FROM source_revisions WHERE source_id=$1', [source.sourceId]);
    expect(revisions.rows[0].n).toBe(2); // seeded + pipeline
    const metadata = await admin.query(
      `SELECT metadata FROM source_revisions WHERE source_id=$1 ORDER BY revision_number DESC LIMIT 1`, [source.sourceId],
    );
    expect(metadata.rows[0].metadata.connector).toBe('manual-text');
    const audit = await admin.query(
      `SELECT action FROM audit_events WHERE target_id=$1 AND action IN ('source.revision_created','extraction.disabled') ORDER BY seq`,
      [source.sourceId],
    );
    // one revision from the API seed, one from the pipeline, then extraction disabled
    expect(audit.rows.map((r) => r.action)).toEqual(['source.revision_created', 'source.revision_created', 'extraction.disabled']);
  });

  it('is idempotent: re-running the same content adds no revision', async () => {
    const source = await createSource(OWNER_TOKEN, GLOBAL_WS);
    const content = `Repeated content ${randomUUID()}`;
    await enqueueProcessSource({ sourceId: source.sourceId, mode: 'manual', content });
    expect(await runQueued()).toBe(true);
    await enqueueProcessSource({ sourceId: source.sourceId, mode: 'manual', content });
    expect(await runQueued()).toBe(true);

    const revisions = await admin.query('SELECT count(*)::int AS n FROM source_revisions WHERE source_id=$1', [source.sourceId]);
    expect(revisions.rows[0].n).toBe(2);
    const duplicates = await admin.query(
      `SELECT count(*)::int AS n FROM audit_events WHERE target_id=$1 AND action='ingest.duplicate'`, [source.sourceId],
    );
    expect(duplicates.rows[0].n).toBe(1);
  });

  it('reports counts through the service result', async () => {
    const source = await createSource(OWNER_TOKEN, GLOBAL_WS);
    const service = actor('SERVICE');
    const result = await asCommitted(context(service), (c) => processSource(c, service, {
      sourceId: source.sourceId, mode: 'manual', content: `Counted ${randomUUID()}`,
    }));
    expect(result).toMatchObject({ documents: 1, newRevisions: 1, duplicates: 0, extraction: 'disabled' });
  });
});

describe('source health and refresh (Phase 2 S11)', () => {
  it('reports revision health and hides job history from non-audit roles', async () => {
    const source = await createSource(OWNER_TOKEN, GLOBAL_WS);
    const owner = await api('GET', `/v1/sources/${source.sourceId}`, OWNER_TOKEN);
    expect(owner.status).toBe(200);
    expect(owner.body.revisionCount).toBe(1);
    expect(owner.body.latestRevision.revision_number).toBe(1);
    expect(Array.isArray(owner.body.jobs)).toBe(true);

    const member = await api('GET', `/v1/sources/${source.sourceId}`, (await import('./helpers.js')).MEMBER_TOKEN);
    expect(member.status).toBe(200);
    expect(member.body.jobs).toEqual([]);

    const other = await api('GET', `/v1/sources/${source.sourceId}`, (await import('./helpers.js')).OTHER_TOKEN);
    expect(other.status).toBe(404);
  });

  it('enqueues at most one refresh per web source per minute', async () => {
    const sourceId = randomUUID();
    await admin.query(
      `INSERT INTO sources(source_id, organization_id, workspace_id, kind, external_ref, title, url, created_by_id)
       VALUES ($1,$2,$3,'WEB',$4,'Web source','http://example.com/docs',$5)`,
      [sourceId, ORG_ID, GLOBAL_WS, `web:${sourceId}`, (await contextFor(OWNER_TOKEN)).actorId],
    );
    const first = await api('POST', `/v1/sources/${sourceId}/refresh`, OWNER_TOKEN);
    expect(first.status).toBe(200);
    expect(first.body.created).toBe(true);
    const second = await api('POST', `/v1/sources/${sourceId}/refresh`, OWNER_TOKEN);
    expect(second.body.created).toBe(false);
    expect(second.body.jobId).toBe(first.body.jobId);

    const member = await api('POST', `/v1/sources/${sourceId}/refresh`, (await import('./helpers.js')).MEMBER_TOKEN);
    expect(member.status).toBe(403);
  });

  it('refuses to refresh a manual source', async () => {
    const source = await createSource(OWNER_TOKEN, GLOBAL_WS);
    const res = await api('POST', `/v1/sources/${source.sourceId}/refresh`, OWNER_TOKEN);
    expect(res.status).toBe(422);
  });
});
