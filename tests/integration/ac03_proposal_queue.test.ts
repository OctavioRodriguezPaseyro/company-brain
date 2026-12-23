import { describe, expect, it } from 'vitest';
import {
  GLOBAL_WS, MEMBER_TOKEN, OWNER_TOKEN, PROJECT_WS, REVIEWER_TOKEN,
  api, createEntity, createProposal, createSource, findTaskFor, unique,
} from './helpers.js';

describe('AC-3 a contributor can create a proposal with evidence and see it queued', () => {
  it('accepts a proposal from a workspace contributor and queues it for review', async () => {
    // member is CONTRIBUTOR in the project workspace (workspace role, not org role).
    const proposal = await createProposal(MEMBER_TOKEN, {
      workspaceId: PROJECT_WS,
      type: 'FACT',
      title: unique('Contributor proposal'),
      claims: true,
      evidence: true,
    });
    expect(proposal.status).toBe(202);
    expect(proposal.body.status).toBe('PENDING_REVIEW');
    expect(proposal.body.reviewRequired).toBe(true);

    const task = await findTaskFor(proposal.body.knowledgeId);
    expect(task).toBeTruthy();
    expect(task.revision_id).toBe(proposal.body.revisionId);
    expect(task.content_hash).toBe(proposal.body.contentHash);

    const detail = await api('GET', `/v1/review-tasks/${task.review_task_id}`, REVIEWER_TOKEN);
    expect(detail.status).toBe(200);
    expect(detail.body.evidence.length).toBeGreaterThan(0);
    expect(detail.body.claims.length).toBeGreaterThan(0);
  });

  it('requires evidence for FACT proposals', async () => {
    const res = await createProposal(OWNER_TOKEN, { type: 'FACT', evidence: false });
    expect(res.status).toBe(422);
  });

  it('rejects evidence pointing at an unknown source revision', async () => {
    const entity = await createEntity(OWNER_TOKEN, GLOBAL_WS);
    const res = await api('POST', '/v1/knowledge/proposals', OWNER_TOKEN, {
      workspaceId: GLOBAL_WS,
      type: 'NOTE',
      title: unique('Bad evidence'),
      content: 'x',
      entityMentions: [entity.alias],
      evidence: [{ sourceRevisionId: '00000000-0000-4000-8000-000000000000', locator: {}, quote: 'q' }],
    }, { 'idempotency-key': crypto.randomUUID() });
    expect(res.status).toBe(422);
  });

  it('denies source and entity writes to a read-only member', async () => {
    const source = await api('POST', '/v1/sources', MEMBER_TOKEN, {
      workspaceId: GLOBAL_WS, title: 'denied', content: 'x',
    });
    expect(source.status).toBe(403);
    const entity = await api('POST', '/v1/entities', MEMBER_TOKEN, {
      workspaceId: GLOBAL_WS, type: 'CONCEPT', canonicalName: unique('Denied'),
    });
    expect(entity.status).toBe(403);
  });

  it('denies proposal creation to a plain org member without propose permission', async () => {
    const source = await createSource(OWNER_TOKEN, GLOBAL_WS);
    const res = await api('POST', '/v1/knowledge/proposals', MEMBER_TOKEN, {
      workspaceId: GLOBAL_WS,
      type: 'NOTE',
      title: unique('Denied'),
      content: 'x',
      evidence: [{ sourceRevisionId: source.sourceRevisionId, locator: {}, quote: 'q' }],
    }, { 'idempotency-key': crypto.randomUUID() });
    expect(res.status).toBe(403);
  });

  it('denies proposal creation into an unreadable workspace', async () => {
    const res = await api('POST', '/v1/knowledge/proposals', OWNER_TOKEN, {
      workspaceId: '00000000-0000-4000-8000-000000000000',
      type: 'NOTE',
      title: unique('Nowhere'),
      content: 'x',
    }, { 'idempotency-key': crypto.randomUUID() });
    expect(res.status).toBe(404);
  });
});
