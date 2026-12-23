import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { Identity } from '../db.js';
import { fingerprint } from '../hash.js';
import { writeAuditEvent } from './audit.js';

export interface ReportConflictInput {
  kind: 'CONTRADICTION' | 'DUPLICATE' | 'STALE_EVIDENCE' | 'AMBIGUOUS_ENTITY';
  claimIds?: string[];
  revisionIds?: string[];
  description: string;
}

/**
 * Records a reported conflict without changing any claim (08 §4.11).
 * Duplicate reports for the same payload return the existing conflict.
 */
export async function reportConflict(
  client: PoolClient,
  identity: Identity,
  input: ReportConflictInput,
): Promise<{ conflictId: string; existing: boolean }> {
  const payloadHash = fingerprint({
    kind: input.kind,
    claimIds: input.claimIds ?? [],
    revisionIds: input.revisionIds ?? [],
    description: input.description,
  });
  const existing = await client.query(
    `SELECT conflict_id FROM conflicts WHERE organization_id=$1 AND payload_hash=$2`,
    [identity.organizationId, payloadHash],
  );
  if (existing.rows[0]) return { conflictId: String(existing.rows[0].conflict_id), existing: true };

  const conflictId = randomUUID();
  await client.query(
    `INSERT INTO conflicts(conflict_id, organization_id, kind, status, involved_claim_ids,
        involved_revision_ids, detected_by, detected_by_id, detection_method, description, payload_hash)
     VALUES ($1,$2,$3,'OPEN',$4::uuid[],$5::uuid[],$6,$7,'LLM',$8,$9)`,
    [conflictId, identity.organizationId, input.kind, input.claimIds ?? [], input.revisionIds ?? [],
     identity.actorType, identity.actorId, input.description, payloadHash],
  );
  await writeAuditEvent(client, identity, {
    action: 'conflict.created', targetType: 'CONFLICT', targetId: conflictId,
    metadata: { kind: input.kind },
  });
  return { conflictId, existing: false };
}
