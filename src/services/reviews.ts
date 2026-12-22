import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { Identity } from '../db.js';
import { fail } from '../errors.js';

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

  const self = await client.query('SELECT self_approval_allowed($1) AS allowed', [row.organization_id]);
  if (String(row.created_by_id) === identity.actorId && !Boolean(self.rows[0]?.allowed)) {
    await audit(client, identity, 'approval.self_denied', String(row.target_id));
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
  await audit(client, identity, 'revision.approved', String(row.target_id), String(row.content_hash));
  return { knowledgeId: String(row.target_id), revisionId: String(row.revision_id), status: 'APPROVED', reviewId };
}

export async function reject(client: PoolClient, identity: Identity, taskId: string, rationale: string): Promise<unknown> {
  await assertHuman(client, identity);
  if (!rationale) fail('VALIDATION_ERROR', 'rationale required', { fieldErrors: [{ field: 'rationale', code: 'missing_evidence' }] });
  const task = await client.query(
    `SELECT t.*, i.workspace_id, i.organization_id, r.content_hash, r.hash_algorithm,
            r.canonicalization_version FROM review_tasks t
       JOIN knowledge_items i ON i.knowledge_id=t.target_id
       JOIN knowledge_revisions r ON r.revision_id=t.revision_id WHERE t.review_task_id=$1 FOR UPDATE OF t`,
    [taskId],
  );
  const row = task.rows[0];
  if (!row) fail('NOT_FOUND', 'review task not found');
  if (!await permission(client, 'approve', String(row.workspace_id))) fail('FORBIDDEN', 'approve permission required');
  const reviewId = randomUUID();
  await client.query(
    `INSERT INTO reviews(review_id,organization_id,target_type,target_id,revision_id,content_hash,hash_algorithm,
        canonicalization_version,decision,reviewer_id,reviewer_role,comments)
     VALUES ($1,$2,'KNOWLEDGE_REVISION',$3,$4,$5,$6,$7,'REJECT',$8,'REVIEWER',$9)`,
    [reviewId, row.organization_id, row.target_id, row.revision_id, row.content_hash, row.hash_algorithm,
     row.canonicalization_version, identity.actorId, rationale],
  );
  await client.query(`UPDATE knowledge_revisions SET status='REJECTED' WHERE revision_id=$1`, [row.revision_id]);
  // A rejected corrective revision must not erase an already approved revision.
  await client.query(
    `UPDATE knowledge_items SET status='REJECTED'
      WHERE knowledge_id=$1 AND current_revision_id IS NULL`,
    [row.target_id],
  );
  await client.query(`UPDATE review_tasks SET status='DECIDED', review_id=$1 WHERE review_task_id=$2`, [reviewId, taskId]);
  await audit(client, identity, 'revision.rejected', String(row.target_id), String(row.content_hash));
  return { knowledgeId: String(row.target_id), status: 'REJECTED' };
}

async function audit(client: PoolClient, identity: Identity, action: string, targetId: string, afterHash?: string): Promise<void> {
  await client.query(
    `INSERT INTO audit_events(organization_id, actor_type, actor_id, action, target_type, target_id, after_hash, request_id)
     VALUES ($1,$2,$3,$4,'KNOWLEDGE',$5,$6,$7)`,
    [identity.organizationId, identity.actorType, identity.actorId, action, targetId, afterHash ?? null, identity.requestId],
  );
}
