import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { getKnowledge } from '../../src/services/knowledge.js';
import { ensureUserKey } from '../../src/services/user-keys.js';
import {
  MEMBER_TOKEN, ORG_ID, OWNER_TOKEN, PERSONAL_WS, REVIEWER_TOKEN,
  addWorkspaceMember, admin, api, asCommitted, createProposal, createWorkspace, findTaskFor, openActor,
  seedActor, unique,
} from './helpers.js';

/** Fixture: approves a revision directly (personal review cannot be done by another actor). */
async function approveDirectly(knowledgeId: string, revisionId: string): Promise<void> {
  await admin.query('BEGIN');
  await admin.query(`SELECT set_config('app.approval_helper','on',true)`);
  await admin.query(`UPDATE knowledge_revisions SET status='APPROVED' WHERE revision_id=$1`, [revisionId]);
  await admin.query(`UPDATE knowledge_items SET current_revision_id=$1, status='APPROVED' WHERE knowledge_id=$2`, [revisionId, knowledgeId]);
  await admin.query('COMMIT');
}

describe('personal content encryption (Phase 5 core)', () => {
  it('seals personal revisions and evidence at write, decrypting only for the owner', async () => {
    const marker = `sealed-${randomUUID()}`;
    const proposal = await createProposal(MEMBER_TOKEN, {
      workspaceId: PERSONAL_WS, type: 'NOTE', title: `Personal ${marker}`, content: `secret ${marker}`,
    });
    expect(proposal.status).toBe(202);

    const stored = await admin.query(
      `SELECT content, content_ciphertext IS NOT NULL AS sealed, wrapped_dek IS NOT NULL AS wrapped, key_id
         FROM knowledge_revisions WHERE revision_id=$1`, [proposal.body.revisionId],
    );
    expect(stored.rows[0].content).toBe('[encrypted]');
    expect(stored.rows[0].sealed).toBe(true);
    expect(stored.rows[0].wrapped).toBe(true);
    expect(stored.rows[0].key_id).toBeTruthy();
    const evidence = await admin.query(
      `SELECT quote, quote_ciphertext IS NOT NULL AS sealed FROM knowledge_evidence WHERE revision_id=$1`,
      [proposal.body.revisionId],
    );
    expect(evidence.rows[0].quote).toBe('[encrypted]');
    expect(evidence.rows[0].sealed).toBe(true);

    await approveDirectly(proposal.body.knowledgeId, proposal.body.revisionId);
    const owner = await api('GET', `/v1/knowledge/${proposal.body.knowledgeId}`, MEMBER_TOKEN);
    expect(owner.status).toBe(200);
    expect(owner.body.revision.contentState).toBe('SEALED');
    expect(owner.body.revision.content).toBe(`secret ${marker}`);
    expect(owner.body.evidence[0].quote).toBeTruthy();

    expect((await api('GET', `/v1/knowledge/${proposal.body.knowledgeId}`, REVIEWER_TOKEN)).status).toBe(404);
  });

  it('keeps company knowledge in plaintext', async () => {
    const proposal = await createProposal(OWNER_TOKEN, { type: 'NOTE', content: 'company plaintext' });
    const stored = await admin.query(
      `SELECT content, key_id FROM knowledge_revisions WHERE revision_id=$1`, [proposal.body.revisionId]);
    expect(stored.rows[0].content).toBe('company plaintext');
    expect(stored.rows[0].key_id).toBeNull();
  });

  it('refuses to revise sealed content', async () => {
    const proposal = await createProposal(MEMBER_TOKEN, { workspaceId: PERSONAL_WS, type: 'NOTE' });
    const task = await admin.query('SELECT review_task_id FROM review_tasks WHERE target_id=$1', [proposal.body.knowledgeId]);
    const res = await api('POST', `/v1/review-tasks/${task.rows[0].review_task_id}/modify`, MEMBER_TOKEN, {
      content: 'new content', comment: 'edit',
    });
    expect(res.status).toBe(409);
  });

  it('agrees on one user key under concurrent first writes', async () => {
    const actor = await seedActor({ role: 'MEMBER' });
    const a = await openActor({ organizationId: ORG_ID, actorType: 'USER', actorId: actor.userId });
    const b = await openActor({ organizationId: ORG_ID, actorType: 'USER', actorId: actor.userId });
    const pa = ensureUserKey(a.client, actor.userId);
    const pb = ensureUserKey(b.client, actor.userId);
    // The row-lock winner must commit first; which one wins is not deterministic.
    const winner = await Promise.race([pa.then(() => 'a' as const), pb.then(() => 'b' as const)]);
    await (winner === 'a' ? a.commit() : b.commit());
    const ka = await pa;
    const kb = await pb;
    await (winner === 'a' ? b.commit() : a.commit());
    expect(ka).toBe(kb);
    const stored = await admin.query('SELECT key_id FROM users WHERE user_id=$1', [actor.userId]);
    expect(stored.rows[0].key_id).toBe(ka);
  });

  it('is unrecoverable after erasure while company knowledge remains readable', async () => {
    const actor = await seedActor({ role: 'MEMBER' });
    const workspaceId = await createWorkspace({ kind: 'PERSONAL', ownerUserId: actor.userId });
    await addWorkspaceMember(workspaceId, actor.userId, 'WORKSPACE_ADMIN');
    const proposal = await createProposal(actor.token, { workspaceId, type: 'NOTE', content: 'erase me' });
    expect(proposal.status).toBe(202);
    await approveDirectly(proposal.body.knowledgeId, proposal.body.revisionId);

    const erasure = await api('POST', '/v1/erasure-requests', OWNER_TOKEN, {
      subjectUserId: actor.userId, reason: 'test erasure',
    });
    expect(erasure.status).toBe(201);
    const approver = await seedActor({ role: 'OWNER' });
    expect((await api('POST', `/v1/erasure-requests/${erasure.body.erasureRequestId}/approve`, approver.token)).status).toBe(200);

    const ctx = { organizationId: ORG_ID, actorType: 'USER', actorId: actor.userId };
    const result = await asCommitted(ctx, (c) => getKnowledge(c, proposal.body.knowledgeId)) as any;
    expect(result.revision.contentState).toBe('ERASED');
    expect(result.revision.content).toBeNull();
    expect(result.evidence[0].quote).toBeNull();

    const company = await createProposal(OWNER_TOKEN, { type: 'NOTE', content: 'company still readable' });
    await approveDirectly(company.body.knowledgeId, company.body.revisionId);
    const readable = await api('GET', `/v1/knowledge/${company.body.knowledgeId}`, OWNER_TOKEN);
    expect(readable.status).toBe(200);
    expect(readable.body.revision.content).toBe('company still readable');
  });
});

describe('personal content lifecycle (CB-10)', () => {
  it('lets the personal workspace owner approve their own note', async () => {
    const proposal = await createProposal(MEMBER_TOKEN, { workspaceId: PERSONAL_WS, type: 'NOTE' });
    expect(proposal.status).toBe(202);
    const task = await findTaskFor(proposal.body.knowledgeId, MEMBER_TOKEN);
    expect(task).toBeTruthy();

    const approval = await api('POST', `/v1/review-tasks/${task.review_task_id}/approve`, MEMBER_TOKEN, {
      expectedCurrentRevisionId: null,
    });
    expect(approval.status).toBe(200);

    const got = await api('GET', `/v1/knowledge/${proposal.body.knowledgeId}`, MEMBER_TOKEN);
    expect(got.status).toBe(200);
    expect(got.body.status).toBe('APPROVED');
    expect(got.body.revision.contentState).toBe('SEALED');
    // Still private: no other actor can read it.
    expect((await api('GET', `/v1/knowledge/${proposal.body.knowledgeId}`, REVIEWER_TOKEN)).status).toBe(404);
  });

  it('finds approved personal content by its sealed body for the owner only', async () => {
    const marker = unique('SealedBody');
    const proposal = await createProposal(MEMBER_TOKEN, {
      workspaceId: PERSONAL_WS, type: 'NOTE', title: unique('Personal Search'), content: `secret ${marker}`,
    });

    const before = await api('GET', `/v1/knowledge?query=${encodeURIComponent(marker)}`, MEMBER_TOKEN);
    expect(before.body.results).toEqual([]);

    const task = await findTaskFor(proposal.body.knowledgeId, MEMBER_TOKEN);
    const approval = await api('POST', `/v1/review-tasks/${task.review_task_id}/approve`, MEMBER_TOKEN, {
      expectedCurrentRevisionId: null,
    });
    expect(approval.status).toBe(200);

    const owner = await api('GET', `/v1/knowledge?query=${encodeURIComponent(marker)}`, MEMBER_TOKEN);
    const hit = owner.body.results.find((r: any) => r.knowledge_id === proposal.body.knowledgeId);
    expect(hit).toBeTruthy();
    expect(hit.content).toBe(`secret ${marker}`);

    const other = await api('GET', `/v1/knowledge?query=${encodeURIComponent(marker)}`, REVIEWER_TOKEN);
    expect(other.body.results).toEqual([]);
  });

  it('rejects non-human proposals in a personal workspace explicitly', async () => {
    const agent = await api('POST', '/v1/agents', OWNER_TOKEN, {
      name: `Personal agent ${unique('agent')}`, workspaceId: PERSONAL_WS, permissions: ['read', 'propose'],
    });
    expect(agent.status).toBe(201);
    const credential = await api('POST', `/v1/agents/${agent.body.agentId}/credentials`, OWNER_TOKEN, { ttlDays: 1 });
    expect(credential.status).toBe(201);

    const proposal = await createProposal(credential.body.token, {
      workspaceId: PERSONAL_WS, type: 'NOTE', evidence: false,
    });
    expect(proposal.status).toBe(403);
    expect(proposal.body.error.message).toMatch(/personal content/);
  });
});
