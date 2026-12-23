import { randomBytes, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { KeyDestroyedError, LocalKms } from '../../src/crypto/kms.js';
import { isKeyUsable } from '../../src/services/erasure.js';
import { MEMBER_TOKEN, ORG_ID, OWNER_TOKEN, admin, api, asCommitted, contextFor, seedActor } from './helpers.js';

const kms = new LocalKms(Buffer.alloc(32, 7));

async function requestErasure(subjectUserId: string, token = OWNER_TOKEN) {
  const res = await api('POST', '/v1/erasure-requests', token, { subjectUserId, reason: 'test request' });
  expect(res.status).toBe(201);
  return res.body.erasureRequestId as string;
}

describe('erasure workflow and local KMS stub (Phase 5 P5-2/P5-3/P5-4)', () => {
  it('wraps and unwraps data keys, refusing destroyed keys', () => {
    const keyId = randomUUID();
    const dek = randomBytes(32);
    const wrapped = kms.wrap(keyId, dek);
    expect(kms.unwrap(keyId, wrapped, false)).toEqual(dek);
    expect(() => kms.unwrap(keyId, wrapped, true)).toThrow(KeyDestroyedError);
    // A different key cannot unwrap it.
    expect(() => kms.unwrap(randomUUID(), wrapped, false)).toThrow();
  });

  it('executes a reviewed erasure: key tombstoned, identity erased, credentials revoked', async () => {
    const subject = await seedActor({ role: 'MEMBER' });
    const keyId = randomUUID();
    await admin.query(`UPDATE users SET key_id=$1 WHERE user_id=$2`, [keyId, subject.userId]);

    const agentId = randomUUID();
    await admin.query(
      `INSERT INTO agents(agent_id, organization_id, name, owner_user_id) VALUES ($1,$2,'subject agent',$3)`,
      [agentId, ORG_ID, subject.userId],
    );
    const erasureRequestId = await requestErasure(subject.userId);

    const selfApprove = await api('POST', `/v1/erasure-requests/${erasureRequestId}/approve`, OWNER_TOKEN);
    expect(selfApprove.status).toBe(403);

    const approver = await seedActor({ role: 'OWNER' });
    const approved = await api('POST', `/v1/erasure-requests/${erasureRequestId}/approve`, approver.token);
    expect(approved.status).toBe(200);
    expect(approved.body).toMatchObject({ status: 'EXECUTED', keyDestroyed: true });

    const user = await admin.query('SELECT status, email, display_name FROM users WHERE user_id=$1', [subject.userId]);
    expect(user.rows[0].status).toBe('ERASED');
    expect(user.rows[0].email).toContain('@invalid');
    expect(user.rows[0].display_name).toBe('[erased]');
    expect((await admin.query('SELECT count(*)::int AS n FROM organization_members WHERE user_id=$1 AND revoked_at IS NULL', [subject.userId])).rows[0].n).toBe(0);
    // Credentials are not mutated; they are refused because the user is erased.
    expect((await api('GET', '/v1/workspaces', subject.token)).status).toBe(401);
    const agent = await admin.query('SELECT status FROM agents WHERE agent_id=$1', [agentId]);
    expect(agent.rows[0].status).toBe('REVOKED');

    const destroyed = await asCommitted(await contextFor(approver.token), (c) => isKeyUsable(c, keyId));
    expect(destroyed).toBe(false);

    const request = await admin.query('SELECT status, key_destroyed_at FROM erasure_requests WHERE erasure_request_id=$1', [erasureRequestId]);
    expect(request.rows[0].status).toBe('EXECUTED');
    expect(request.rows[0].key_destroyed_at).toBeTruthy();

    expect((await api('POST', `/v1/erasure-requests/${erasureRequestId}/approve`, approver.token)).status).toBe(409);
  });

  it('blocks execution under a legal hold', async () => {
    const subject = await seedActor({ role: 'MEMBER' });
    const erasureRequestId = await requestErasure(subject.userId);
    expect((await api('POST', `/v1/erasure-requests/${erasureRequestId}/hold`, OWNER_TOKEN, { legalHold: true })).status).toBe(200);
    const approver = await seedActor({ role: 'OWNER' });
    const res = await api('POST', `/v1/erasure-requests/${erasureRequestId}/approve`, approver.token);
    expect(res.status).toBe(409);
    expect(res.body.error.message).toMatch(/legal hold/);
  });

  it('lets a subject request their own erasure but not approve it, and supports rejection', async () => {
    const subject = await seedActor({ role: 'MEMBER' });
    const self = await api('POST', '/v1/erasure-requests', subject.token, { subjectUserId: subject.userId, reason: 'self' });
    expect(self.status).toBe(201);
    expect((await api('POST', `/v1/erasure-requests/${self.body.erasureRequestId}/approve`, subject.token)).status).toBe(403);

    const rejected = await api('POST', `/v1/erasure-requests/${self.body.erasureRequestId}/reject`, OWNER_TOKEN, { reason: 'keep for now' });
    expect(rejected.status).toBe(200);
    expect((await admin.query('SELECT status FROM erasure_requests WHERE erasure_request_id=$1', [self.body.erasureRequestId])).rows[0].status).toBe('REJECTED');
  });

  it('requires erase permission to request erasure of someone else', async () => {
    const subject = await seedActor({ role: 'MEMBER' });
    const res = await api('POST', '/v1/erasure-requests', MEMBER_TOKEN, { subjectUserId: subject.userId, reason: 'x' });
    expect(res.status).toBe(403);
  });
});
