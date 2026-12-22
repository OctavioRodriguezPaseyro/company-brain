import { describe, expect, it } from 'vitest';
import {
  MEMBER_TOKEN, OWNER_TOKEN, REVIEWER_TOKEN,
  admin, api, createProposal, findTaskFor,
} from './helpers.js';

async function pendingProposal() {
  const proposal = await createProposal(OWNER_TOKEN, { type: 'NOTE' });
  const task = await findTaskFor(proposal.body.knowledgeId);
  return { proposal, task };
}

describe('security reviews: quarantine and release (charter item 10)', () => {
  it('quarantines a pending proposal and removes it from retrieval', async () => {
    const { proposal, task } = await pendingProposal();
    const res = await api('POST', `/v1/review-tasks/${task.review_task_id}/quarantine`, REVIEWER_TOKEN, {
      securityRationale: 'prompt injection signal in content',
      signalId: crypto.randomUUID(),
    });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('QUARANTINED');

    const item = await admin.query('SELECT status FROM knowledge_items WHERE knowledge_id=$1', [proposal.body.knowledgeId]);
    expect(item.rows[0].status).toBe('QUARANTINED');
    const review = await admin.query(
      `SELECT decision, content_hash, decision_context FROM reviews WHERE review_id=$1`,
      [res.body.reviewId],
    );
    expect(review.rows[0].decision).toBe('QUARANTINE');
    expect(review.rows[0].content_hash).toBe(proposal.body.contentHash);
    expect(review.rows[0].decision_context.signalId).toBeTruthy();

    const search = await api('GET', `/v1/knowledge?query=${encodeURIComponent('Proposal')}`, OWNER_TOKEN);
    expect(search.body.results.map((r: any) => r.knowledge_id)).not.toContain(proposal.body.knowledgeId);
  });

  it('requires quarantine permission and a rationale', async () => {
    const { task } = await pendingProposal();
    expect((await api('POST', `/v1/review-tasks/${task.review_task_id}/quarantine`, MEMBER_TOKEN, {
      securityRationale: 'x',
    })).status).toBe(403);
    expect((await api('POST', `/v1/review-tasks/${task.review_task_id}/quarantine`, REVIEWER_TOKEN, {})).status).toBe(422);
  });

  it('releases only by a different authorized actor, back to pending review', async () => {
    const { proposal, task } = await pendingProposal();
    const quarantined = await api('POST', `/v1/review-tasks/${task.review_task_id}/quarantine`, REVIEWER_TOKEN, {
      securityRationale: 'concern',
    });
    expect(quarantined.status).toBe(200);

    // The quarantining reviewer cannot release their own action.
    expect((await api('POST', `/v1/knowledge/${proposal.body.knowledgeId}/release`, REVIEWER_TOKEN, {
      securityRationale: 'rechecked',
    })).status).toBe(403);
    // A member lacks release permission.
    expect((await api('POST', `/v1/knowledge/${proposal.body.knowledgeId}/release`, MEMBER_TOKEN, {
      securityRationale: 'rechecked',
    })).status).toBe(403);

    const released = await api('POST', `/v1/knowledge/${proposal.body.knowledgeId}/release`, OWNER_TOKEN, {
      securityRationale: 'integrity rechecked on unchanged hash',
    });
    expect(released.status).toBe(200);
    expect(released.body.status).toBe('PENDING_REVIEW');

    const review = await admin.query(
      `SELECT decision, content_hash FROM reviews WHERE review_id=$1`,
      [released.body.reviewId],
    );
    expect(review.rows[0].decision).toBe('RELEASE');
    expect(review.rows[0].content_hash).toBe(proposal.body.contentHash);

    const item = await admin.query('SELECT status FROM knowledge_items WHERE knowledge_id=$1', [proposal.body.knowledgeId]);
    expect(item.rows[0].status).toBe('PENDING_REVIEW');
    const queue = await api('GET', '/v1/review-tasks', REVIEWER_TOKEN);
    expect(queue.body.some((t: any) => t.target_id === proposal.body.knowledgeId)).toBe(true);
  });

  it('rejects release of an item that is not quarantined', async () => {
    const { proposal } = await pendingProposal();
    const res = await api('POST', `/v1/knowledge/${proposal.body.knowledgeId}/release`, OWNER_TOKEN, {
      securityRationale: 'nothing to release',
    });
    expect(res.status).toBe(409);
  });
});
