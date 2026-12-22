import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { OWNER_TOKEN, REVIEWER_TOKEN, admin, api, createProposal, findTaskFor } from './helpers.js';

async function pendingProposal() {
  const proposal = await createProposal(OWNER_TOKEN, { type: 'NOTE' });
  const task = await findTaskFor(proposal.body.knowledgeId);
  return { proposal, task };
}

describe('review operation idempotency (charter item 12)', () => {
  it('replays an approval with the same key instead of deciding twice', async () => {
    const { task } = await pendingProposal();
    const key = randomUUID();
    const body = { expectedCurrentRevisionId: null };

    const first = await api('POST', `/v1/review-tasks/${task.review_task_id}/approve`, REVIEWER_TOKEN, body, { 'idempotency-key': key });
    const second = await api('POST', `/v1/review-tasks/${task.review_task_id}/approve`, REVIEWER_TOKEN, body, { 'idempotency-key': key });
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.body.reviewId).toBe(first.body.reviewId);
    expect(second.body.knowledgeId).toBe(first.body.knowledgeId);

    const reviews = await admin.query('SELECT count(*)::int AS n FROM reviews WHERE review_id=$1', [first.body.reviewId]);
    expect(reviews.rows[0].n).toBe(1);
  });

  it('conflicts when a review key is reused with a different payload', async () => {
    const { task } = await pendingProposal();
    const key = randomUUID();
    const first = await api('POST', `/v1/review-tasks/${task.review_task_id}/approve`, REVIEWER_TOKEN, {
      expectedCurrentRevisionId: null,
    }, { 'idempotency-key': key });
    expect(first.status).toBe(200);

    const second = await api('POST', `/v1/review-tasks/${task.review_task_id}/approve`, REVIEWER_TOKEN, {
      expectedCurrentRevisionId: randomUUID(),
    }, { 'idempotency-key': key });
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('IDEMPOTENCY_CONFLICT');
  });

  it('replays a rejection', async () => {
    const { task } = await pendingProposal();
    const key = randomUUID();
    const body = { rationale: 'insufficient evidence' };
    const first = await api('POST', `/v1/review-tasks/${task.review_task_id}/reject`, REVIEWER_TOKEN, body, { 'idempotency-key': key });
    const second = await api('POST', `/v1/review-tasks/${task.review_task_id}/reject`, REVIEWER_TOKEN, body, { 'idempotency-key': key });
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.body).toEqual(first.body);
    const reviews = await admin.query(
      `SELECT count(*)::int AS n FROM reviews WHERE revision_id=(SELECT revision_id FROM review_tasks WHERE review_task_id=$1) AND decision='REJECT'`,
      [task.review_task_id],
    );
    expect(reviews.rows[0].n).toBe(1);
  });

  it('validates the idempotency key format', async () => {
    const { task } = await pendingProposal();
    const res = await api('POST', `/v1/review-tasks/${task.review_task_id}/approve`, REVIEWER_TOKEN, {
      expectedCurrentRevisionId: null,
    }, { 'idempotency-key': 'not-a-uuid' });
    expect(res.status).toBe(422);
  });
});
