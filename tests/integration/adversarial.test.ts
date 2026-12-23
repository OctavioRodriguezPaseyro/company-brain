import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  GLOBAL_WS, MEMBER_TOKEN, ORG_ID, OTHER_TOKEN, OWNER_TOKEN, PERSONAL_WS,
  admin, api, asRuntime, contextFor, createApprovedItem, createEntity, createProposal,
} from './helpers.js';

/** Fixture: approves a personal revision directly (only its owner could review it). */
async function approveDirectly(knowledgeId: string, revisionId: string): Promise<void> {
  await admin.query('BEGIN');
  await admin.query(`SELECT set_config('app.approval_helper','on',true)`);
  await admin.query(`UPDATE knowledge_revisions SET status='APPROVED' WHERE revision_id=$1`, [revisionId]);
  await admin.query(`UPDATE knowledge_items SET current_revision_id=$1, status='APPROVED' WHERE knowledge_id=$2`, [revisionId, knowledgeId]);
  await admin.query('COMMIT');
}

async function privateItemForMember(): Promise<string> {
  const proposal = await createProposal(MEMBER_TOKEN, { workspaceId: PERSONAL_WS, type: 'NOTE', title: `Private ${randomUUID()}` });
  expect(proposal.status).toBe(202);
  await approveDirectly(proposal.body.knowledgeId, proposal.body.revisionId);
  return proposal.body.knowledgeId;
}

async function seedApprovedRelationship(fromId: string, toId: string): Promise<string> {
  const relationshipId = randomUUID();
  const owner = await contextFor(OWNER_TOKEN);
  await admin.query(
    `INSERT INTO knowledge_relationships(relationship_id, organization_id, from_kind, from_id,
        to_kind, to_id, relation_type, status, payload_hash, created_by_type, created_by_id)
     VALUES ($1,$2,'KNOWLEDGE',$3,'KNOWLEDGE',$4,'RELATED_TO','APPROVED',$5,'USER',$6)`,
    [relationshipId, ORG_ID, fromId, toId, 'a'.repeat(64), owner.actorId],
  );
  return relationshipId;
}

async function relatedFrom(token: string, knowledgeId: string) {
  const res = await api('POST', '/mcp', token, {
    jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: { name: 'get_related', arguments: { from: { kind: 'KNOWLEDGE', id: knowledgeId } } },
  });
  const text = res.body.result?.content?.[0]?.text;
  return { isError: res.body.result?.isError === true, value: text ? JSON.parse(text) : undefined };
}

describe('adversarial: relationship traversal cannot reveal a private endpoint', () => {
  it('filters an approved relationship whose target is not readable', async () => {
    const publicItem = await createApprovedItem(OWNER_TOKEN, { type: 'NOTE' });
    const privateItem = await privateItemForMember();
    const publicTail = await createApprovedItem(OWNER_TOKEN, { type: 'NOTE' });
    const edgeIn = await seedApprovedRelationship(publicItem.knowledgeId, privateItem);
    const edgeOut = await seedApprovedRelationship(privateItem, publicTail.knowledgeId);

    // The owner cannot read the private item, so neither edge may appear.
    const ownerView = await relatedFrom(OWNER_TOKEN, publicItem.knowledgeId);
    expect(ownerView.isError).toBe(false);
    expect(ownerView.value.edges).toEqual([]);

    // No two-hop discovery through the hidden node either.
    const tailView = await relatedFrom(OWNER_TOKEN, publicTail.knowledgeId);
    expect(tailView.value.edges).toEqual([]);

    // Direct SQL under the owner's context also hides both rows.
    const owner = await contextFor(OWNER_TOKEN);
    await asRuntime(owner, async (client) => {
      const rows = await client.query(
        'SELECT relationship_id FROM knowledge_relationships WHERE relationship_id = ANY($1::uuid[])',
        [[edgeIn, edgeOut]],
      );
      expect(rows.rows).toEqual([]);
    });

    // The private item's owner can read both endpoints and therefore the edge.
    const memberView = await relatedFrom(MEMBER_TOKEN, publicItem.knowledgeId);
    expect(memberView.value.edges.map((e: any) => e.to.id)).toContain(privateItem);
  });
});

describe('adversarial: identity, scope and idempotency boundaries', () => {
  it('cannot create a relationship to an endpoint of another organization', async () => {
    const entity = await createEntity(OWNER_TOKEN, GLOBAL_WS);
    const res = await api('POST', '/v1/relationships', OWNER_TOKEN, {
      fromKind: 'ENTITY', fromId: entity.entityId,
      toKind: 'KNOWLEDGE', toId: '00000000-0000-4000-8000-000000000000',
      relationType: 'RELATED_TO',
    }, { 'idempotency-key': randomUUID() });
    expect(res.status).toBe(404);
  });

  it('rejects a forged organization in client headers', async () => {
    const res = await api('GET', '/v1/agents', OTHER_TOKEN, undefined, {
      'x-organization-id': ORG_ID, 'x-actor-id': (await contextFor(OWNER_TOKEN)).actorId,
    });
    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });

  it('scopes idempotency keys per actor: one actor cannot replay another\'s response', async () => {
    const key = randomUUID();
    const owner = await api('POST', '/v1/knowledge/proposals', OWNER_TOKEN, {
      workspaceId: GLOBAL_WS, type: 'NOTE', title: 'owner proposal', content: 'x',
    }, { 'idempotency-key': key });
    expect(owner.status).toBe(202);
    const member = await api('POST', '/v1/knowledge/proposals', MEMBER_TOKEN, {
      workspaceId: GLOBAL_WS, type: 'NOTE', title: 'member proposal', content: 'x',
    }, { 'idempotency-key': key });
    // Different actor: either its own result or a permission error, never the owner's ids.
    if (member.status === 202) expect(member.body.knowledgeId).not.toBe(owner.body.knowledgeId);
    else expect([403, 404]).toContain(member.status);
  });

  it('never returns content of a workspace the actor cannot read', async () => {
    const entity = await createEntity(OWNER_TOKEN, GLOBAL_WS);
    const res = await api('POST', '/v1/entities/resolve', OTHER_TOKEN, { alias: entity.alias, workspaceId: GLOBAL_WS });
    expect(res.body.resolution).toBe('UNRESOLVED');
  });
});
