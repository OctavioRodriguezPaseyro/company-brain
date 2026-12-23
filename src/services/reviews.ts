import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { Identity } from '../db.js';
import { fail } from '../errors.js';
import { writeAuditEvent } from './audit.js';

async function permission(client: PoolClient, name: string, workspaceId: string): Promise<boolean> {
  const result = await client.query('SELECT has_permission($1,$2) AS allowed', [name, workspaceId]);
  return Boolean(result.rows[0]?.allowed);
}

async function assertHuman(client: PoolClient, identity: Identity): Promise<void> {
  if (identity.actorType !== 'USER') fail('FORBIDDEN', 'only human reviewers may decide reviews');
}

export async function listReviewTasks(client: PoolClient): Promise<unknown[]> {
  const result = await client.query(
    `SELECT t.review_task_id, t.target_type, t.target_id, t.revision_id, t.content_hash,
            t.status, t.priority, t.due_at, t.assignee_user_id, i.type, i.workspace_id,
            r.title, r.content_hash, r.hash_algorithm, r.canonicalization_version
       FROM review_tasks t
       JOIN knowledge_items i ON i.knowledge_id=t.target_id
       JOIN knowledge_revisions r ON r.revision_id=t.revision_id
      WHERE t.status IN ('CREATED','ASSIGNED','IN_PROGRESS')
      ORDER BY t.priority DESC, t.created_at`,
  );
  return result.rows;
}

export async function getReviewTask(client: PoolClient, taskId: string): Promise<unknown> {
  const task = await client.query(
    `SELECT t.*, i.type, i.status AS item_status, i.current_revision_id, i.workspace_id,
            r.title, r.content, r.structured, r.language, r.content_hash, r.hash_algorithm,
            r.canonicalization_version, r.status AS revision_status, r.created_by_id
       FROM review_tasks t
       JOIN knowledge_items i ON i.knowledge_id=t.target_id
       JOIN knowledge_revisions r ON r.revision_id=t.revision_id
      WHERE t.review_task_id=$1`,
    [taskId],
  );
  const row = task.rows[0];
  if (!row) fail('NOT_FOUND', 'review task not found');
  const current = await client.query(
    `SELECT revision_id, title, content, content_hash FROM knowledge_revisions WHERE revision_id=$1`,
    [row.current_revision_id ?? null],
  );
  const evidence = await client.query(
    `SELECT e.evidence_id, e.source_revision_id, e.locator, e.quote, e.status, s.title AS source_title
       FROM knowledge_evidence e
       LEFT JOIN source_revisions sr ON sr.source_revision_id=e.source_revision_id
       LEFT JOIN sources s ON s.source_id=sr.source_id
      WHERE e.revision_id=$1`,
    [row.revision_id],
  );
  const claims = await client.query('SELECT * FROM knowledge_claims WHERE revision_id=$1', [row.revision_id]);
  return { ...row, current: current.rows[0] ?? null, evidence: evidence.rows, claims: claims.rows };
}

export async function approve(
  client: PoolClient,
  identity: Identity,
  taskId: string,
  expectedCurrentRevisionId: string | null,
  comment?: string,
): Promise<unknown> {
  await assertHuman(client, identity);
  const task = await client.query(
    `SELECT t.*, i.workspace_id, i.organization_id, r.content_hash, r.hash_algorithm,
            r.canonicalization_version, r.status AS revision_status, r.authority, r.created_by_id
       FROM review_tasks t
       JOIN knowledge_items i ON i.knowledge_id=t.target_id
       JOIN knowledge_revisions r ON r.revision_id=t.revision_id
      WHERE t.review_task_id=$1 FOR UPDATE OF t`,
    [taskId],
  );
  const row = task.rows[0];
  if (!row) fail('NOT_FOUND', 'review task not found');
  if (!['CREATED', 'ASSIGNED', 'IN_PROGRESS'].includes(String(row.status))) {
    fail('CONFLICT', 'review task already decided');
  }
  if (!await permission(client, 'approve', String(row.workspace_id))) fail('FORBIDDEN', 'approve permission required');
  if (row.revision_status !== 'PENDING_REVIEW') fail('STALE_REVISION', 'revision is not pending review');

  const self = await client.query(
    'SELECT self_approval_allowed_for_workspace($1,$2) AS allowed',
    [row.organization_id, row.workspace_id],
  );
  if (String(row.created_by_id) === identity.actorId && !Boolean(self.rows[0]?.allowed)) {
    await writeAuditEvent(client, identity, { action: 'approval.self_denied', targetType: 'KNOWLEDGE', targetId: String(row.target_id) });
    fail('FORBIDDEN', 'self approval is not permitted');
  }

  const item = await client.query(
    'SELECT current_revision_id FROM knowledge_items WHERE knowledge_id=$1 FOR UPDATE',
    [row.target_id],
  );
  const current = item.rows[0]?.current_revision_id ?? null;
  if (current !== expectedCurrentRevisionId) fail('STALE_REVISION', 'expected current revision mismatch');

  const role = await client.query(
    `SELECT role FROM organization_members
      WHERE organization_id=$1 AND user_id=$2 AND revoked_at IS NULL`,
    [row.organization_id, identity.actorId],
  );
  const reviewerRole = String(role.rows[0]?.role ?? 'MEMBER');

  // No RETURNING: the SELECT policy cannot see the review before commit.
  const reviewId = randomUUID();
  await client.query(
    `INSERT INTO reviews(review_id, organization_id, target_type, target_id, revision_id, content_hash,
        hash_algorithm, canonicalization_version, decision, reviewer_id, reviewer_role, comments)
     VALUES ($1,$2,'KNOWLEDGE_REVISION',$3,$4,$5,$6,$7,'APPROVE',$8,$9,$10)`,
    [reviewId, row.organization_id, row.target_id, row.revision_id, row.content_hash, row.hash_algorithm,
     row.canonicalization_version, identity.actorId, reviewerRole, comment ?? null],
  );

  if (current) {
    await client.query(
      `UPDATE knowledge_revisions SET status='SUPERSEDED', superseded_at=now()
        WHERE revision_id=$1 AND status='APPROVED'`,
      [current],
    );
  }
  await client.query(`UPDATE knowledge_revisions SET status='APPROVED' WHERE revision_id=$1`, [row.revision_id]);
  await client.query(`SET LOCAL app.approval_helper = 'on'`);
  await client.query(
    `UPDATE knowledge_items SET current_revision_id=$1, status='APPROVED', authority=$2, updated_at=now()
      WHERE knowledge_id=$3`,
    [row.revision_id, row.authority, row.target_id],
  );
  await client.query(`SET LOCAL app.approval_helper = 'off'`);
  await client.query(
    `UPDATE review_tasks SET status='DECIDED', review_id=$1, updated_at=now() WHERE review_task_id=$2`,
    [reviewId, taskId],
  );
  await writeAuditEvent(client, identity, {
    action: 'revision.approved', targetType: 'KNOWLEDGE', targetId: String(row.target_id), afterHash: String(row.content_hash),
  });
  return { knowledgeId: String(row.target_id), revisionId: String(row.revision_id), status: 'APPROVED', reviewId };
}

export async function reject(client: PoolClient, identity: Identity, taskId: string, rationale: string): Promise<unknown> {
  await assertHuman(client, identity);
  if (!rationale) fail('VALIDATION_ERROR', 'rationale required', { fieldErrors: [{ field: 'rationale', code: 'missing_evidence' }] });
  const task = await client.query(
    `SELECT t.*, i.workspace_id, i.organization_id, r.content_hash, r.hash_algorithm,
            r.canonicalization_version, r.status AS revision_status FROM review_tasks t
       JOIN knowledge_items i ON i.knowledge_id=t.target_id
       JOIN knowledge_revisions r ON r.revision_id=t.revision_id WHERE t.review_task_id=$1 FOR UPDATE OF t`,
    [taskId],
  );
  const row = task.rows[0];
  if (!row) fail('NOT_FOUND', 'review task not found');
  if (!['CREATED', 'ASSIGNED', 'IN_PROGRESS'].includes(String(row.status))) {
    fail('CONFLICT', 'review task already decided');
  }
  if (row.revision_status !== 'PENDING_REVIEW') fail('STALE_REVISION', 'revision is not pending review');
  if (!await permission(client, 'approve', String(row.workspace_id))) fail('FORBIDDEN', 'approve permission required');
  const role = await orgRole(client, identity);
  const reviewId = randomUUID();
  await client.query(
    `INSERT INTO reviews(review_id,organization_id,target_type,target_id,revision_id,content_hash,hash_algorithm,
        canonicalization_version,decision,reviewer_id,reviewer_role,comments)
     VALUES ($1,$2,'KNOWLEDGE_REVISION',$3,$4,$5,$6,$7,'REJECT',$8,$9,$10)`,
    [reviewId, row.organization_id, row.target_id, row.revision_id, row.content_hash, row.hash_algorithm,
     row.canonicalization_version, identity.actorId, role, rationale],
  );
  await client.query(`UPDATE knowledge_revisions SET status='REJECTED' WHERE revision_id=$1`, [row.revision_id]);
  // A rejected corrective revision must not erase an already approved revision.
  await client.query(
    `UPDATE knowledge_items SET status='REJECTED'
      WHERE knowledge_id=$1 AND current_revision_id IS NULL`,
    [row.target_id],
  );
  await client.query(`UPDATE review_tasks SET status='DECIDED', review_id=$1 WHERE review_task_id=$2`, [reviewId, taskId]);
  await writeAuditEvent(client, identity, {
    action: 'revision.rejected', targetType: 'KNOWLEDGE', targetId: String(row.target_id), afterHash: String(row.content_hash),
  });
  return { knowledgeId: String(row.target_id), status: 'REJECTED' };
}

async function orgRole(client: PoolClient, identity: Identity): Promise<string> {
  const role = await client.query(
    `SELECT role FROM organization_members
      WHERE organization_id=$1 AND user_id=$2 AND revoked_at IS NULL`,
    [identity.organizationId, identity.actorId],
  );
  return String(role.rows[0]?.role ?? 'MEMBER');
}

/** Security action: quarantine a pending (or approved) revision. */
export async function quarantine(
  client: PoolClient,
  identity: Identity,
  taskId: string,
  securityRationale: string,
  signalId?: string,
): Promise<unknown> {
  await assertHuman(client, identity);
  if (!securityRationale) fail('VALIDATION_ERROR', 'security rationale required');
  const task = await client.query(
    `SELECT t.*, i.workspace_id, i.organization_id, r.content_hash, r.hash_algorithm,
            r.canonicalization_version, r.status AS revision_status
       FROM review_tasks t
       JOIN knowledge_items i ON i.knowledge_id=t.target_id
       JOIN knowledge_revisions r ON r.revision_id=t.revision_id
      WHERE t.review_task_id=$1 FOR UPDATE OF t`,
    [taskId],
  );
  const row = task.rows[0];
  if (!row) fail('NOT_FOUND', 'review task not found');
  // A decided task is still the handle for a security action on an APPROVED
  // revision (04 §5: APPROVED --> QUARANTINED). Pending tasks keep the old rule.
  const decidedButApproved = String(row.status) === 'DECIDED' && String(row.revision_status) === 'APPROVED';
  if (!['CREATED', 'ASSIGNED', 'IN_PROGRESS'].includes(String(row.status)) && !decidedButApproved) {
    fail('CONFLICT', 'review task already decided');
  }
  if (!await permission(client, 'quarantine', String(row.workspace_id))) fail('FORBIDDEN', 'quarantine permission required');
  if (!['PENDING_REVIEW', 'APPROVED'].includes(String(row.revision_status))) {
    fail('STALE_REVISION', 'revision cannot be quarantined from its current state');
  }

  const reviewId = randomUUID();
  await client.query(
    `INSERT INTO reviews(review_id, organization_id, target_type, target_id, revision_id, content_hash,
        hash_algorithm, canonicalization_version, decision, reviewer_id, reviewer_role, decision_context, comments)
     VALUES ($1,$2,'KNOWLEDGE_REVISION',$3,$4,$5,$6,$7,'QUARANTINE',$8,$9,$10::jsonb,$11)`,
    [reviewId, row.organization_id, row.target_id, row.revision_id, row.content_hash, row.hash_algorithm,
     row.canonicalization_version, identity.actorId, await orgRole(client, identity),
     JSON.stringify(signalId ? { signalId } : {}), securityRationale],
  );
  await client.query(`UPDATE knowledge_revisions SET status='QUARANTINED' WHERE revision_id=$1`, [row.revision_id]);
  await client.query(`UPDATE knowledge_items SET status='QUARANTINED' WHERE knowledge_id=$1`, [row.target_id]);
  await client.query(`UPDATE review_tasks SET status='DECIDED', review_id=$1 WHERE review_task_id=$2 AND status <> 'DECIDED'`, [reviewId, taskId]);
  await writeAuditEvent(client, identity, {
    action: 'revision.quarantined', targetType: 'KNOWLEDGE', targetId: String(row.target_id), afterHash: String(row.content_hash),
  });
  return { knowledgeId: String(row.target_id), revisionId: String(row.revision_id), status: 'QUARANTINED', reviewId };
}

/**
 * Security release: requires release permission, a different actor than the
 * one who quarantined, and a written rationale. The revision returns to
 * PENDING_REVIEW -- it is never restored to APPROVED without a new approval.
 */
export async function release(
  client: PoolClient,
  identity: Identity,
  knowledgeId: string,
  securityRationale: string,
): Promise<unknown> {
  await assertHuman(client, identity);
  if (!securityRationale) fail('VALIDATION_ERROR', 'security rationale required');
  const item = await client.query(
    `SELECT knowledge_id, organization_id, workspace_id, status FROM knowledge_items
      WHERE knowledge_id=$1 FOR UPDATE`,
    [knowledgeId],
  );
  const row = item.rows[0];
  if (!row) fail('NOT_FOUND', 'knowledge item not found');
  if (row.status !== 'QUARANTINED') fail('CONFLICT', 'knowledge item is not quarantined');
  if (!await permission(client, 'release', String(row.workspace_id))) fail('FORBIDDEN', 'release permission required');

  const last = await client.query(
    `SELECT r.review_id, r.revision_id, r.content_hash, r.hash_algorithm, r.canonicalization_version, r.reviewer_id
       FROM reviews r
      WHERE r.target_type='KNOWLEDGE_REVISION' AND r.target_id=$1 AND r.decision='QUARANTINE'
      ORDER BY r.created_at DESC LIMIT 1`,
    [knowledgeId],
  );
  const quarantineReview = last.rows[0];
  if (!quarantineReview) fail('CONFLICT', 'no quarantine record to release');
  if (String(quarantineReview.reviewer_id) === identity.actorId) {
    fail('FORBIDDEN', 'the actor who quarantined cannot release the same target');
  }

  const reviewId = randomUUID();
  await client.query(
    `INSERT INTO reviews(review_id, organization_id, target_type, target_id, revision_id, content_hash,
        hash_algorithm, canonicalization_version, decision, reviewer_id, reviewer_role, comments)
     VALUES ($1,$2,'KNOWLEDGE_REVISION',$3,$4,$5,$6,$7,'RELEASE',$8,$9,$10)`,
    [reviewId, row.organization_id, knowledgeId, quarantineReview.revision_id, quarantineReview.content_hash,
     quarantineReview.hash_algorithm, quarantineReview.canonicalization_version, identity.actorId,
     await orgRole(client, identity), securityRationale],
  );
  await client.query(`UPDATE knowledge_revisions SET status='PENDING_REVIEW' WHERE revision_id=$1`, [quarantineReview.revision_id]);
  await client.query(`UPDATE knowledge_items SET status='PENDING_REVIEW' WHERE knowledge_id=$1`, [knowledgeId]);
  await client.query(
    `INSERT INTO review_tasks(organization_id, target_type, target_id, revision_id, content_hash, status, workspace_id)
     VALUES ($1,'KNOWLEDGE_REVISION',$2,$3,$4,'CREATED',$5)`,
    [row.organization_id, knowledgeId, quarantineReview.revision_id, quarantineReview.content_hash, row.workspace_id],
  );
  await writeAuditEvent(client, identity, {
    action: 'revision.released', targetType: 'KNOWLEDGE', targetId: knowledgeId, afterHash: String(quarantineReview.content_hash),
  });
  return { knowledgeId, revisionId: String(quarantineReview.revision_id), status: 'PENDING_REVIEW', reviewId };
}

