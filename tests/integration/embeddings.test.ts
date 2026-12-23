import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import { DeterministicEmbeddingProvider, DisabledEmbeddingProvider } from '../../src/services/embeddings.js';
import { enqueueJob, processNextJob } from '../../src/services/jobs.js';
import { buildJobHandlers } from '../../src/worker-handlers.js';
import {
  GLOBAL_WS, MEMBER_TOKEN, ORG_ID, OTHER_TOKEN, OWNER_TOKEN, PERSONAL_WS,
  admin, api, asCommitted, asRuntime, contextFor, createApprovedItem, env,
} from './helpers.js';

async function embed(token: string, knowledgeId: string) {
  const res = await api('POST', `/v1/knowledge/${knowledgeId}/embed`, token);
  expect(res.status).toBe(201);
  return res.body;
}

describe('embeddings and semantic retrieval (Phase 7 P7-1/P7-2/P7-4)', () => {
  it('stores a 1536-dimension embedding and ranks the nearest authorized item first', async () => {
    // Unique per run: the shared test database accumulates earlier corpora.
    const term = `vacation${crypto.randomUUID().slice(0, 8)}`;
    const a = await createApprovedItem(OWNER_TOKEN, { type: 'NOTE', title: 'Leave', content: `${term} days policy twenty five days` });
    const b = await createApprovedItem(OWNER_TOKEN, { type: 'NOTE', title: 'Security', content: 'security review required for admin access' });
    await embed(OWNER_TOKEN, a.knowledgeId);
    await embed(OWNER_TOKEN, b.knowledgeId);

    const stored = await admin.query('SELECT vector_dims(embedding)::int AS d FROM knowledge_embeddings WHERE revision_id=$1', [a.revisionId]);
    expect(stored.rows[0].d).toBe(1536);

    const res = await api('POST', '/v1/knowledge/semantic-search', OWNER_TOKEN, { query: term });
    expect(res.status).toBe(200);
    expect(res.body.results[0].knowledge_id).toBe(a.knowledgeId);
    expect(res.body.meta.model).toBe(new DeterministicEmbeddingProvider().model);
  });

  it('re-embeds the same revision and model without duplicating', async () => {
    const item = await createApprovedItem(OWNER_TOKEN, { type: 'NOTE', content: 'reembed me' });
    await embed(OWNER_TOKEN, item.knowledgeId);
    await embed(OWNER_TOKEN, item.knowledgeId);
    const rows = await admin.query('SELECT count(*)::int AS n FROM knowledge_embeddings WHERE revision_id=$1', [item.revisionId]);
    expect(rows.rows[0].n).toBe(1);
  });

  it('never lets an unauthorized vector affect results', async () => {
    // A private personal item, approved and embedded directly (fixture only).
    const owner = await contextFor(OWNER_TOKEN);
    const member = await contextFor(MEMBER_TOKEN);
    const revisionId = (await admin.query(
      `INSERT INTO knowledge_items(organization_id, workspace_id, type, status, authority, created_by_type, created_by_id, owner_user_id)
       VALUES ($1,$2,'NOTE','PENDING_REVIEW','UNVERIFIED_MANUAL','USER',$3,$3) RETURNING knowledge_id`,
      [ORG_ID, PERSONAL_WS, member.actorId],
    )).rows[0].knowledge_id;
    const rev = (await admin.query(
      `INSERT INTO knowledge_revisions(organization_id, knowledge_id, revision_number, title, content, content_hash, status, created_by_id)
       VALUES ($1,$2,1,'Private secret','vacation days secret',$3,'APPROVED',$4) RETURNING revision_id`,
      [ORG_ID, revisionId, 'a'.repeat(64), member.actorId],
    )).rows[0].revision_id;
    await admin.query('BEGIN');
    await admin.query(`SELECT set_config('app.approval_helper','on',true)`);
    await admin.query(`UPDATE knowledge_items SET current_revision_id=$1, status='APPROVED' WHERE knowledge_id=$2`, [rev, revisionId]);
    await admin.query('COMMIT');
    await admin.query(
      `INSERT INTO knowledge_embeddings(organization_id, workspace_id, revision_id, model, embedding)
       VALUES ($1,$2,$3,$4,('[1' || repeat(',0', 1535) || ']')::vector)`,
      [ORG_ID, PERSONAL_WS, rev, new DeterministicEmbeddingProvider().model],
    );

    const shared = await createApprovedItem(OWNER_TOKEN, { type: 'NOTE', content: 'vacation days policy' });
    await embed(OWNER_TOKEN, shared.knowledgeId);

    const res = await api('POST', '/v1/knowledge/semantic-search', OWNER_TOKEN, { query: 'vacation days' });
    const ids = res.body.results.map((r: any) => r.knowledge_id);
    expect(ids).not.toContain(revisionId);
    expect(ids).toContain(shared.knowledgeId);
    expect(owner.actorId).toBeTruthy();
  });

  it('hides embeddings across organizations in SQL', async () => {
    const other = await contextFor(OTHER_TOKEN);
    await asRuntime(other, async (client) => {
      expect((await client.query('SELECT count(*)::int AS n FROM knowledge_embeddings')).rows[0].n).toBe(0);
    });
  });

  it('requires curate permission and approved knowledge to embed', async () => {
    const item = await createApprovedItem(OWNER_TOKEN, { type: 'NOTE' });
    expect((await api('POST', `/v1/knowledge/${item.knowledgeId}/embed`, MEMBER_TOKEN)).status).toBe(403);
    const pending = await api('POST', '/v1/knowledge/proposals', OWNER_TOKEN, {
      workspaceId: GLOBAL_WS, type: 'NOTE', title: 'pending embed', content: 'x',
    }, { 'idempotency-key': crypto.randomUUID() });
    expect((await api('POST', `/v1/knowledge/${pending.body.knowledgeId}/embed`, OWNER_TOKEN)).status).toBe(409);
  });

  it('only matches embeddings of the same model', async () => {
    const item = await createApprovedItem(OWNER_TOKEN, { type: 'NOTE', content: 'model scoped content' });
    await admin.query(
      `INSERT INTO knowledge_embeddings(organization_id, workspace_id, revision_id, model, embedding)
       VALUES ($1,$2,$3,'other-model',('[1' || repeat(',0', 1535) || ']')::vector)`,
      [ORG_ID, GLOBAL_WS, item.revisionId],
    );
    const res = await api('POST', '/v1/knowledge/semantic-search', OWNER_TOKEN, { query: 'model scoped' });
    expect(res.body.results.map((r: any) => r.knowledge_id)).not.toContain(item.knowledgeId);
  });

  it('embeds an approved revision through the real worker job handler', async () => {
    const item = await createApprovedItem(OWNER_TOKEN, { type: 'NOTE', content: 'job embedded content' });
    const owner = await contextFor(OWNER_TOKEN);
    const ownerIdentity = { ...owner, scopes: ['*'], requestId: randomUUID() };
    const job = await asCommitted(owner, (c) =>
      enqueueJob(c, ownerIdentity, 'embed_revision', { revisionId: item.revisionId }, { idempotencyKey: randomUUID() }));
    const service = {
      organizationId: ORG_ID, actorType: 'SERVICE' as const,
      actorId: '00000000-0000-4000-8000-0000000000a1', scopes: [], requestId: randomUUID(),
    };
    const handlers = buildJobHandlers({ embeddingProvider: new DeterministicEmbeddingProvider() });
    for (let i = 0; i < 25; i++) {
      const row = await admin.query('SELECT status FROM jobs WHERE job_id=$1', [job.jobId]);
      if (row.rows[0].status !== 'QUEUED') break;
      await asCommitted({ organizationId: ORG_ID, actorType: 'SERVICE', actorId: service.actorId }, (c) =>
        processNextJob(c, service, `embed-test:${randomUUID()}`, handlers));
    }
    const status = await admin.query('SELECT status FROM jobs WHERE job_id=$1', [job.jobId]);
    expect(status.rows[0].status).toBe('SUCCEEDED');
    const rows = await admin.query('SELECT count(*)::int AS n FROM knowledge_embeddings WHERE revision_id=$1', [item.revisionId]);
    expect(rows.rows[0].n).toBe(1);
  });

  it('returns PROVIDER_UNAVAILABLE without an embedding provider, keeping lexical search', async () => {
    const noProvider = buildApp(env.DATABASE_URL!, { embeddingProvider: new DisabledEmbeddingProvider() });
    const semantic = await noProvider.inject({
      method: 'POST', url: '/v1/knowledge/semantic-search',
      headers: { authorization: `Bearer ${OWNER_TOKEN}` }, payload: { query: 'anything' },
    });
    expect(semantic.statusCode).toBe(503);
    expect(JSON.parse(semantic.body).error.code).toBe('PROVIDER_UNAVAILABLE');

    const term = `lexical${Date.now()}`;
    await createApprovedItem(OWNER_TOKEN, { type: 'NOTE', title: term, content: term });
    const lexical = await noProvider.inject({
      method: 'GET', url: `/v1/knowledge?query=${term}`,
      headers: { authorization: `Bearer ${OWNER_TOKEN}` },
    });
    expect(lexical.statusCode).toBe(200);
    expect(JSON.parse(lexical.body).results.length).toBeGreaterThan(0);
    await noProvider.close();
  });
});
