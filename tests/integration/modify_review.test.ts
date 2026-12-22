import { describe, expect, it } from 'vitest';
import {
  MEMBER_TOKEN, OWNER_TOKEN, REVIEWER_TOKEN,
  admin, api, createProposal, findTaskFor, unique,
} from './helpers.js';

describe('modify review decision (charter item 10)', () => {
  it('rejects the old revision, creates a new hashed revision and a new task', async () => {
    const proposal = await createProposal(OWNER_TOKEN, { type: 'NOTE' });
    const task = await findTaskFor(proposal.body.knowledgeId);
    const newTitle = unique('Modified title');

    const res = await api('POST', `/v1/review-tasks/${task.review_task_id}/modify`, REVIEWER_TOKEN, {
      title: newTitle,
      content: 'corrected content',
      comment: 'corrected a factual error',
    });
    expect(res.status).toBe(200);
    expect(res.body.previousRevisionId).toBe(proposal.body.revisionId);
    expect(res.body.revisionId).not.toBe(proposal.body.revisionId);
    expect(res.body.contentHash).not.toBe(proposal.body.contentHash);

    const oldRevision = await admin.query('SELECT status FROM knowledge_revisions WHERE revision_id=$1', [proposal.body.revisionId]);
    expect(oldRevision.rows[0].status).toBe('REJECTED');
    const oldTask = await admin.query('SELECT status FROM review_tasks WHERE review_task_id=$1', [task.review_task_id]);
    expect(oldTask.rows[0].status).toBe('CANCELLED');

    const newRevision = await admin.query(
      'SELECT status, title, content_hash, revision_number FROM knowledge_revisions WHERE revision_id=$1',
      [res.body.revisionId],
    );
    expect(newRevision.rows[0].status).toBe('PENDING_REVIEW');
    expect(newRevision.rows[0].title).toBe(newTitle);
    expect(newRevision.rows[0].content_hash).toBe(res.body.contentHash);
    expect(newRevision.rows[0].revision_number).toBe(2);

    const review = await admin.query(
      'SELECT decision, revision_id, content_hash, decision_context FROM reviews WHERE review_id=$1',
      [res.body.reviewId],
    );
    expect(review.rows[0].decision).toBe('MODIFY');
    expect(review.rows[0].revision_id).toBe(proposal.body.revisionId);
    expect(review.rows[0].content_hash).toBe(proposal.body.contentHash);
    expect(review.rows[0].decision_context.newContentHash).toBe(res.body.contentHash);

    const queue = await api('GET', '/v1/review-tasks', REVIEWER_TOKEN);
    const newTask = queue.body.find((t: any) => t.target_id === proposal.body.knowledgeId);
    expect(newTask).toBeTruthy();
    expect(newTask.revision_id).toBe(res.body.revisionId);
  });

  it('carries claims and evidence over when they are not replaced', async () => {
    const proposal = await createProposal(OWNER_TOKEN, { type: 'FACT' });
    const task = await findTaskFor(proposal.body.knowledgeId);
    const res = await api('POST', `/v1/review-tasks/${task.review_task_id}/modify`, REVIEWER_TOKEN, {
      content: 'tightened wording',
      comment: 'wording only',
    });
    expect(res.status).toBe(200);
    const children = await admin.query(
      `SELECT (SELECT count(*)::int FROM knowledge_claims WHERE revision_id=$1) AS claims,
              (SELECT count(*)::int FROM knowledge_evidence WHERE revision_id=$1) AS evidence`,
      [res.body.revisionId],
    );
    expect(children.rows[0].claims).toBeGreaterThan(0);
    expect(children.rows[0].evidence).toBeGreaterThan(0);
  });

  it('enforces review permission, rationale and task state', async () => {
    const proposal = await createProposal(OWNER_TOKEN, { type: 'NOTE' });
    const task = await findTaskFor(proposal.body.knowledgeId);
    expect((await api('POST', `/v1/review-tasks/${task.review_task_id}/modify`, MEMBER_TOKEN, {
      comment: 'x',
    })).status).toBe(403);
    expect((await api('POST', `/v1/review-tasks/${task.review_task_id}/modify`, REVIEWER_TOKEN, {})).status).toBe(422);

    expect((await api('POST', `/v1/review-tasks/${task.review_task_id}/modify`, REVIEWER_TOKEN, {
      content: 'first edit', comment: 'edit',
    })).status).toBe(200);
    // The task is cancelled: a second modify conflicts.
    expect((await api('POST', `/v1/review-tasks/${task.review_task_id}/modify`, REVIEWER_TOKEN, {
      content: 'second edit', comment: 'edit again',
    })).status).toBe(409);
  });
});
