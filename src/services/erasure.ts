import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { Identity } from '../db.js';
import { fail } from '../errors.js';
import { writeAuditEvent } from './audit.js';

async function requireErase(client: PoolClient): Promise<void> {
  const allowed = await client.query(`SELECT has_permission('erase', NULL) AS allowed`);
  if (!allowed.rows[0]?.allowed) fail('FORBIDDEN', 'erase permission required');
}

/** Whether keyId may still be used to unwrap data keys. */
export async function isKeyUsable(client: PoolClient, keyId: string): Promise<boolean> {
  const destroyed = await client.query('SELECT 1 FROM destroyed_keys WHERE key_id=$1', [keyId]);
  return destroyed.rowCount === 0;
}

export async function createErasureRequest(
  client: PoolClient,
  identity: Identity,
  input: { subjectUserId: string; reason: string },
): Promise<{ erasureRequestId: string }> {
  const self = input.subjectUserId === identity.actorId;
  const allowed = await client.query(`SELECT has_permission('erase', NULL) AS allowed`);
  if (!self && !allowed.rows[0]?.allowed) fail('FORBIDDEN', 'erase permission required');
  const subject = await client.query('SELECT user_id FROM users WHERE user_id=$1', [input.subjectUserId]);
  if (!subject.rows[0]) fail('NOT_FOUND', 'subject not found');

  const erasureRequestId = randomUUID();
  await client.query(
    `INSERT INTO erasure_requests(erasure_request_id, organization_id, subject_user_id, requested_by, scope)
     VALUES ($1,$2,$3,$4,$5::jsonb)`,
    [erasureRequestId, identity.organizationId, input.subjectUserId, identity.actorId,
     JSON.stringify({ reason: input.reason })],
  );
  await writeAuditEvent(client, identity, {
    action: 'erasure.requested', targetType: 'ERASURE', targetId: erasureRequestId,
  });
  return { erasureRequestId };
}

export async function listErasureRequests(client: PoolClient): Promise<unknown[]> {
  const result = await client.query(
    `SELECT erasure_request_id, subject_user_id, requested_by, status, legal_hold,
            reviewed_by, key_destroyed_at, executed_at, created_at
       FROM erasure_requests ORDER BY created_at DESC LIMIT 100`,
  );
  return result.rows;
}

export async function setLegalHold(
  client: PoolClient,
  identity: Identity,
  erasureRequestId: string,
  hold: boolean,
): Promise<{ erasureRequestId: string; legalHold: boolean }> {
  await requireErase(client);
  const updated = await client.query(
    `UPDATE erasure_requests SET legal_hold=$1
      WHERE erasure_request_id=$2 AND status NOT IN ('EXECUTED','REJECTED')
      RETURNING erasure_request_id`,
    [hold, erasureRequestId],
  );
  if (updated.rowCount === 0) fail('NOT_FOUND', 'erasure request not open');
  await writeAuditEvent(client, identity, {
    action: 'erasure.legal_hold_changed', targetType: 'ERASURE', targetId: erasureRequestId,
    metadata: { legalHold: hold },
  });
  return { erasureRequestId, legalHold: hold };
}

export async function rejectErasure(
  client: PoolClient,
  identity: Identity,
  erasureRequestId: string,
  reason: string,
): Promise<{ erasureRequestId: string; status: 'REJECTED' }> {
  await requireErase(client);
  const updated = await client.query(
    `UPDATE erasure_requests SET status='REJECTED', reviewed_by=$1
      WHERE erasure_request_id=$2 AND status NOT IN ('EXECUTED','REJECTED')
      RETURNING erasure_request_id`,
    [identity.actorId, erasureRequestId],
  );
  if (updated.rowCount === 0) fail('CONFLICT', 'erasure request already decided');
  await writeAuditEvent(client, identity, {
    action: 'erasure.rejected', targetType: 'ERASURE', targetId: erasureRequestId,
    metadata: { reason: reason.slice(0, 200) },
  });
  return { erasureRequestId, status: 'REJECTED' };
}

/**
 * Executes an erasure request: destroys the subject's key material reference,
 * tombstones their identity, revokes credentials and memberships. Immutable
 * knowledge and audit history are never rewritten (05 §8).
 *
 * The key "destruction" is a durable tombstone in this local stub; a real KMS
 * deletion is a Phase 8 deployment concern (see docs/legal/ERASURE-ASSESSMENT.md).
 */
export async function approveErasure(
  client: PoolClient,
  identity: Identity,
  erasureRequestId: string,
): Promise<{ erasureRequestId: string; status: 'EXECUTED'; keyDestroyed: boolean }> {
  await requireErase(client);
  const request = await client.query(
    `SELECT erasure_request_id, subject_user_id, requested_by, status, legal_hold
       FROM erasure_requests WHERE erasure_request_id=$1 FOR UPDATE`,
    [erasureRequestId],
  );
  const row = request.rows[0];
  if (!row) fail('NOT_FOUND', 'erasure request not found');
  if (row.status === 'EXECUTED' || row.status === 'REJECTED') fail('CONFLICT', 'erasure request already decided');
  if (row.legal_hold) fail('CONFLICT', 'legal hold is active');
  if (identity.actorId === row.requested_by || identity.actorId === row.subject_user_id) {
    fail('FORBIDDEN', 'separation of duties: requester and subject cannot approve');
  }

  const subject = await client.query(
    `SELECT user_id, key_id, status FROM users WHERE user_id=$1 FOR UPDATE`,
    [row.subject_user_id],
  );
  const user = subject.rows[0];
  if (!user) fail('NOT_FOUND', 'subject not found');
  if (user.status === 'ERASED') fail('CONFLICT', 'subject already erased');

  let keyDestroyed = false;
  if (user.key_id) {
    await client.query(
      `INSERT INTO destroyed_keys(key_id, organization_id, reason, erasure_request_id)
       VALUES ($1,$2,'erasure request',$3) ON CONFLICT (key_id) DO NOTHING`,
      [user.key_id, identity.organizationId, erasureRequestId],
    );
    keyDestroyed = true;
  }

  // Credential rows stay untouched (tombstones); authentication refuses a
  // token whose USER is no longer ACTIVE (migration 013).
  await client.query(
    `UPDATE users SET status='ERASED', email=$2, display_name='[erased]' WHERE user_id=$1`,
    [row.subject_user_id, `erased+${row.subject_user_id}@invalid`],
  );
  await client.query(`UPDATE organization_members SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL`, [row.subject_user_id]);
  await client.query(`UPDATE workspace_members SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL`, [row.subject_user_id]);
  // Agents owned by the subject must not outlive the erasure (audit CB-05).
  await client.query(
    `UPDATE agent_credentials SET revoked_at=now()
      WHERE revoked_at IS NULL
        AND agent_id IN (SELECT agent_id FROM agents WHERE owner_user_id=$1)`,
    [row.subject_user_id],
  );
  await client.query(
    `UPDATE agents SET status='REVOKED', revoked_at=now()
      WHERE owner_user_id=$1 AND revoked_at IS NULL`,
    [row.subject_user_id],
  );

  await client.query(
    `UPDATE erasure_requests
        SET status='EXECUTED', reviewed_by=$1,
            key_destroyed_at = CASE WHEN $2 THEN now() ELSE NULL END,
            executed_at = now()
      WHERE erasure_request_id=$3`,
    [identity.actorId, keyDestroyed, erasureRequestId],
  );
  await writeAuditEvent(client, identity, {
    action: 'erasure.executed', targetType: 'ERASURE', targetId: erasureRequestId,
    metadata: { keyDestroyed },
  });
  return { erasureRequestId, status: 'EXECUTED', keyDestroyed };
}
