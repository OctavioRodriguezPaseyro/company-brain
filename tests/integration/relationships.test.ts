import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  GLOBAL_WS, MEMBER_TOKEN, OTHER_TOKEN, OWNER_TOKEN, REVIEWER_TOKEN,
  admin, api, createApprovedItem, createEntity,
} from './helpers.js';

async function twoItems() {
  const from = await createApprovedItem(OWNER_TOKEN, { type: 'NOTE' });
  const to = await createApprovedItem(OWNER_TOKEN, { type: 'NOTE' });
  return { from, to };
}

function propose(token: string, payload: Record<string, unknown>, key = randomUUID()) {
  return api('POST', '/v1/relationships', token, payload, { 'idempotency-key': key });
}

describe('relationships (charter item 7)', () => {
  it('proposes a relationship between two visible items and lists it', async () => {
    const { from, to } = await twoItems();
    const res = await propose(OWNER_TOKEN, {
      fromKind: 'KNOWLEDGE', fromId: from.knowledgeId,
      toKind: 'KNOWLEDGE', toId: to.knowledgeId,
      relationType: 'SUPPORTED_BY',
    });
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('PROPOSED');
    expect(res.body.payloadHash).toMatch(/^[0-9a-f]{64}$/);

    const list = await api('GET', `/v1/relationships?fromKind=KNOWLEDGE&fromId=${from.knowledgeId}`, OWNER_TOKEN);
    expect(list.status).toBe(200);
    expect(list.body.relationships.map((r: any) => r.relationship_id)).toContain(res.body.relationshipId);

    const audit = await admin.query(
      `SELECT action FROM audit_events WHERE target_id=$1 ORDER BY seq`,
      [res.body.relationshipId],
    );
    expect(audit.rows.map((r) => r.action)).toEqual(['relationship.proposed']);
  });

  it('supports ENTITY endpoints', async () => {
    const entity = await createEntity(OWNER_TOKEN, GLOBAL_WS);
    const item = await createApprovedItem(OWNER_TOKEN, { type: 'NOTE' });
    const res = await propose(OWNER_TOKEN, {
      fromKind: 'ENTITY', fromId: entity.entityId,
      toKind: 'KNOWLEDGE', toId: item.knowledgeId,
      relationType: 'APPLIES_TO',
    });
    expect(res.status).toBe(201);
  });

  it('replays idempotently and reuses a live relationship', async () => {
    const { from, to } = await twoItems();
    const payload = {
      fromKind: 'KNOWLEDGE', fromId: from.knowledgeId,
      toKind: 'KNOWLEDGE', toId: to.knowledgeId,
      relationType: 'RELATED_TO',
    };
    const key = randomUUID();
    const first = await propose(OWNER_TOKEN, payload, key);
    const replay = await propose(OWNER_TOKEN, payload, key);
    expect(replay.body.replayed).toBe(true);
    expect(replay.body.relationshipId).toBe(first.body.relationshipId);

    const again = await propose(OWNER_TOKEN, payload);
    expect(again.status).toBe(200);
    expect(again.body.relationshipId).toBe(first.body.relationshipId);

    const conflict = await propose(OWNER_TOKEN, { ...payload, relationType: 'DEPENDS_ON' }, key);
    expect(conflict.status).toBe(409);
    expect(conflict.body.error.code).toBe('IDEMPOTENCY_CONFLICT');
  });

  it('requires visible endpoints and distinct endpoints', async () => {
    const { from } = await twoItems();
    const missing = await propose(OWNER_TOKEN, {
      fromKind: 'KNOWLEDGE', fromId: from.knowledgeId,
      toKind: 'KNOWLEDGE', toId: '00000000-0000-4000-8000-000000000000',
      relationType: 'RELATED_TO',
    });
    expect(missing.status).toBe(404);

    const self = await propose(OWNER_TOKEN, {
      fromKind: 'KNOWLEDGE', fromId: from.knowledgeId,
      toKind: 'KNOWLEDGE', toId: from.knowledgeId,
      relationType: 'RELATED_TO',
    });
    expect(self.status).toBe(422);
  });

  it('is readable by any endpoint reader, approvable only with approve permission', async () => {
    const { from, to } = await twoItems();
    const res = await propose(OWNER_TOKEN, {
      fromKind: 'KNOWLEDGE', fromId: from.knowledgeId,
      toKind: 'KNOWLEDGE', toId: to.knowledgeId,
      relationType: 'DEPENDS_ON',
    });
    const list = await api('GET', '/v1/relationships', MEMBER_TOKEN);
    expect(list.body.relationships.map((r: any) => r.relationship_id)).toContain(res.body.relationshipId);

    expect((await api('POST', `/v1/relationships/${res.body.relationshipId}/approve`, MEMBER_TOKEN)).status).toBe(403);
    const approved = await api('POST', `/v1/relationships/${res.body.relationshipId}/approve`, REVIEWER_TOKEN);
    expect(approved.status).toBe(200);
    expect(approved.body.status).toBe('APPROVED');
    const row = await admin.query('SELECT status, approved_by FROM knowledge_relationships WHERE relationship_id=$1', [res.body.relationshipId]);
    expect(row.rows[0].status).toBe('APPROVED');
    expect(row.rows[0].approved_by).toBeTruthy();

    expect((await api('POST', `/v1/relationships/${res.body.relationshipId}/approve`, REVIEWER_TOKEN)).status).toBe(409);
    expect((await api('POST', `/v1/relationships/${res.body.relationshipId}/reject`, REVIEWER_TOKEN)).status).toBe(409);
  });

  it('rejects with review permission and filters by status', async () => {
    const { from, to } = await twoItems();
    const res = await propose(OWNER_TOKEN, {
      fromKind: 'KNOWLEDGE', fromId: from.knowledgeId,
      toKind: 'KNOWLEDGE', toId: to.knowledgeId,
      relationType: 'CONTRADICTS',
    });
    const rejected = await api('POST', `/v1/relationships/${res.body.relationshipId}/reject`, REVIEWER_TOKEN);
    expect(rejected.status).toBe(200);
    expect(rejected.body.status).toBe('REJECTED');
    const list = await api('GET', `/v1/relationships?fromId=${from.knowledgeId}&status=REJECTED`, OWNER_TOKEN);
    expect(list.body.relationships.map((r: any) => r.relationship_id)).toContain(res.body.relationshipId);
  });

  it('isolates relationships across organizations', async () => {
    const { from, to } = await twoItems();
    const res = await propose(OWNER_TOKEN, {
      fromKind: 'KNOWLEDGE', fromId: from.knowledgeId,
      toKind: 'KNOWLEDGE', toId: to.knowledgeId,
      relationType: 'RELATED_TO',
    });
    const list = await api('GET', '/v1/relationships', OTHER_TOKEN);
    expect(list.body.relationships).toEqual([]);
    expect((await api('POST', `/v1/relationships/${res.body.relationshipId}/approve`, OTHER_TOKEN)).status).toBe(404);
  });
});
