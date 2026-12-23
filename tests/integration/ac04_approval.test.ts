import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  GLOBAL_WS, MEMBER_TOKEN, OWNER_TOKEN, REVIEWER_TOKEN,
  admin, api, asRuntime, contextFor, createProposal, findTaskFor, seedActorToken,
} from './helpers.js';

describe('AC-4 reviewer sees the exact hash and approval is bound to it', () => {
  it('shows the same content hash the reviewer approves, and records it verbatim', async () => {
    const proposal = await createProposal(OWNER_TOKEN, { type: 'NOTE' });
    const task = await findTaskFor(proposal.body.knowledgeId);

    const bundle = await api('GET', `/v1/review-tasks/${task.review_task_id}`, REVIEWER_TOKEN);
    expect(bundle.status).toBe(200);
    const revision = await admin.query(
      'SELECT content_hash, content FROM knowledge_revisions WHERE revision_id=$1',
      [proposal.body.revisionId],
    );
    expect(bundle.body.content_hash).toBe(revision.rows[0].content_hash);
    expect(bundle.body.content_hash).toBe(proposal.body.contentHash);
    expect(bundle.body.content).toBe(revision.rows[0].content);

    const approval = await api('POST', `/v1/review-tasks/${task.review_task_id}/approve`, REVIEWER_TOKEN, {
      expectedCurrentRevisionId: null,
    });
    expect(approval.status).toBe(200);

    const review = await admin.query(
      `SELECT content_hash, decision, reviewer_id FROM reviews WHERE review_id=$1`,
      [approval.body.reviewId],
    );
    expect(review.rows[0].content_hash).toBe(proposal.body.contentHash);
    expect(review.rows[0].decision).toBe('APPROVE');
    const item = await admin.query(
      'SELECT status, current_revision_id FROM knowledge_items WHERE knowledge_id=$1',
      [proposal.body.knowledgeId],
    );
    expect(item.rows[0].status).toBe('APPROVED');
    expect(item.rows[0].current_revision_id).toBe(proposal.body.revisionId);
  });
});

describe('AC-5 stale or tampered approvals are refused', () => {
  it('rejects a stale expected current revision', async () => {
    const proposal = await createProposal(OWNER_TOKEN, { type: 'NOTE' });
    const task = await findTaskFor(proposal.body.knowledgeId);
    const res = await api('POST', `/v1/review-tasks/${task.review_task_id}/approve`, REVIEWER_TOKEN, {
      expectedCurrentRevisionId: randomUUID(),
    });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('STALE_REVISION');
  });

  it('does not allow a second decision on the same task', async () => {
    const proposal = await createProposal(OWNER_TOKEN, { type: 'NOTE' });
    const task = await findTaskFor(proposal.body.knowledgeId);
    const first = await api('POST', `/v1/review-tasks/${task.review_task_id}/approve`, REVIEWER_TOKEN, {
      expectedCurrentRevisionId: null,
    });
    expect(first.status).toBe(200);
    const second = await api('POST', `/v1/review-tasks/${task.review_task_id}/approve`, REVIEWER_TOKEN, {
      expectedCurrentRevisionId: null,
    });
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('CONFLICT');
  });

  it('refuses a second reject decision with CONFLICT', async () => {
    const proposal = await createProposal(OWNER_TOKEN, { type: 'NOTE' });
    const task = await findTaskFor(proposal.body.knowledgeId);
    expect((await api('POST', `/v1/review-tasks/${task.review_task_id}/reject`, REVIEWER_TOKEN, { rationale: 'first' })).status).toBe(200);
    const second = await api('POST', `/v1/review-tasks/${task.review_task_id}/reject`, REVIEWER_TOKEN, { rationale: 'second' });
    expect(second.status).toBe(409);
  });

  it('denies a review row whose hash does not match the revision', async () => {
    const proposal = await createProposal(OWNER_TOKEN, { type: 'NOTE' });
    const reviewer = await contextFor(REVIEWER_TOKEN, GLOBAL_WS);
    await expect(asRuntime(reviewer, async (client) => {
      await client.query(
        `INSERT INTO reviews(review_id, organization_id, target_type, target_id, revision_id, content_hash,
            decision, reviewer_id, reviewer_role)
         VALUES ($1,$2,'KNOWLEDGE_REVISION',$3,$4,$5,'APPROVE',$6,'REVIEWER')`,
        [randomUUID(), reviewer.organizationId, proposal.body.knowledgeId, proposal.body.revisionId,
          'f'.repeat(64), reviewer.actorId],
      );
    })).rejects.toThrow(/row-level security/);
  });

  it('denies a review row attributed to a different reviewer', async () => {
    const proposal = await createProposal(OWNER_TOKEN, { type: 'NOTE' });
    const reviewer = await contextFor(REVIEWER_TOKEN, GLOBAL_WS);
    const otherUser = await admin.query(`SELECT user_id FROM users WHERE email='owner@company.test'`);
    await expect(asRuntime(reviewer, async (client) => {
      await client.query(
        `INSERT INTO reviews(review_id, organization_id, target_type, target_id, revision_id, content_hash,
            decision, reviewer_id, reviewer_role)
         VALUES ($1,$2,'KNOWLEDGE_REVISION',$3,$4,$5,'APPROVE',$6,'OWNER')`,
        [randomUUID(), reviewer.organizationId, proposal.body.knowledgeId, proposal.body.revisionId,
          proposal.body.contentHash, otherUser.rows[0].user_id],
      );
    })).rejects.toThrow(/row-level security/);
  });
});

describe('AC-6 separation of duties', () => {
  it('denies approval to an actor without approve permission', async () => {
    const proposal = await createProposal(OWNER_TOKEN, { type: 'NOTE' });
    const task = await findTaskFor(proposal.body.knowledgeId);
    const res = await api('POST', `/v1/review-tasks/${task.review_task_id}/approve`, MEMBER_TOKEN, {
      expectedCurrentRevisionId: null,
    });
    expect(res.status).toBe(403);
  });

  it('denies self-approval under the default policy', async () => {
    const proposal = await createProposal(OWNER_TOKEN, { type: 'NOTE' });
    const task = await findTaskFor(proposal.body.knowledgeId);
    const res = await api('POST', `/v1/review-tasks/${task.review_task_id}/approve`, OWNER_TOKEN, {
      expectedCurrentRevisionId: null,
    });
    expect(res.status).toBe(403);
    expect(res.body.error.message).toMatch(/self approval/);
  });

  it('denies approval to a non-human agent credential', async () => {
    const agentToken = await seedActorToken('AGENT');
    const proposal = await createProposal(OWNER_TOKEN, { type: 'NOTE' });
    const task = await findTaskFor(proposal.body.knowledgeId);
    const res = await api('POST', `/v1/review-tasks/${task.review_task_id}/approve`, agentToken, {
      expectedCurrentRevisionId: null,
    });
    expect(res.status).toBe(403);
  });
});

describe('security actions on approved revisions (CB-24)', () => {
  it('quarantines an approved revision through its decided task, keeping the approval review', async () => {
    const proposal = await createProposal(OWNER_TOKEN, { type: 'NOTE' });
    const task = await findTaskFor(proposal.body.knowledgeId);
    const approval = await api('POST', `/v1/review-tasks/${task.review_task_id}/approve`, REVIEWER_TOKEN, {
      expectedCurrentRevisionId: null,
    });
    expect(approval.status).toBe(200);

    const res = await api('POST', `/v1/review-tasks/${task.review_task_id}/quarantine`, OWNER_TOKEN, {
      securityRationale: 'source compromised',
    });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('QUARANTINED');

    const item = await admin.query('SELECT status FROM knowledge_items WHERE knowledge_id=$1', [proposal.body.knowledgeId]);
    expect(item.rows[0].status).toBe('QUARANTINED');
    const kept = await admin.query('SELECT review_id, status FROM review_tasks WHERE review_task_id=$1', [task.review_task_id]);
    expect(kept.rows[0].status).toBe('DECIDED');
    expect(kept.rows[0].review_id).toBe(approval.body.reviewId);
  });
});
