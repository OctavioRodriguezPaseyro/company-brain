import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  GLOBAL_WS, MEMBER_TOKEN, OWNER_TOKEN, PROJECT_WS,
  api, createEntity, createSource, unique,
} from './helpers.js';

async function proposalPayload(token: string, workspaceId: string) {
  // Entity fixtures are curated by the owner; the proposal uses the given actor.
  const entity = await createEntity(OWNER_TOKEN, GLOBAL_WS);
  const source = await createSource(token, workspaceId);
  return {
    workspaceId,
    type: 'NOTE' as const,
    title: unique('Idem'),
    content: 'idempotent content',
    entityMentions: [entity.alias],
    evidence: [{ sourceRevisionId: source.sourceRevisionId, locator: { kind: 'text' }, quote: 'q' }],
  };
}

describe('AC-8 idempotency', () => {
  it('replays the stored response for the same key and payload', async () => {
    const payload = await proposalPayload(OWNER_TOKEN, GLOBAL_WS);
    const key = randomUUID();
    const first = await api('POST', '/v1/knowledge/proposals', OWNER_TOKEN, payload, { 'idempotency-key': key });
    const second = await api('POST', '/v1/knowledge/proposals', OWNER_TOKEN, payload, { 'idempotency-key': key });
    expect(first.status).toBe(202);
    expect(second.status).toBe(202);
    expect(second.body.replayed).toBe(true);
    expect(second.body.knowledgeId).toBe(first.body.knowledgeId);
    expect(second.body.revisionId).toBe(first.body.revisionId);
    expect(second.body.contentHash).toBe(first.body.contentHash);
  });

  it('conflicts when the same key is reused with a different payload', async () => {
    const payload = await proposalPayload(OWNER_TOKEN, GLOBAL_WS);
    const key = randomUUID();
    const first = await api('POST', '/v1/knowledge/proposals', OWNER_TOKEN, payload, { 'idempotency-key': key });
    expect(first.status).toBe(202);
    const changed = { ...payload, content: 'different content' };
    const second = await api('POST', '/v1/knowledge/proposals', OWNER_TOKEN, changed, { 'idempotency-key': key });
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('IDEMPOTENCY_CONFLICT');
  });

  it('scopes the key per actor', async () => {
    const key = randomUUID();
    const memberPayload = await proposalPayload(MEMBER_TOKEN, PROJECT_WS);
    const ownerPayload = await proposalPayload(OWNER_TOKEN, GLOBAL_WS);
    expect((await api('POST', '/v1/knowledge/proposals', MEMBER_TOKEN, memberPayload, { 'idempotency-key': key })).status).toBe(202);
    expect((await api('POST', '/v1/knowledge/proposals', OWNER_TOKEN, ownerPayload, { 'idempotency-key': key })).status).toBe(202);
  });

  it('requires a UUID idempotency key', async () => {
    const payload = await proposalPayload(OWNER_TOKEN, GLOBAL_WS);
    const res = await api('POST', '/v1/knowledge/proposals', OWNER_TOKEN, payload, { 'idempotency-key': 'not-a-uuid' });
    expect(res.status).toBe(422);
  });
});
