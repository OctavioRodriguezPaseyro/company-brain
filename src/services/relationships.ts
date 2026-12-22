import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { Identity } from '../db.js';
import { fail } from '../errors.js';
import { fingerprint } from '../hash.js';
import { withIdempotency } from '../idempotency.js';

const KINDS = ['KNOWLEDGE', 'ENTITY'] as const;
const RELATION_TYPES = ['DERIVED_FROM', 'SUPPORTED_BY', 'CONTRADICTS', 'SUPERSEDES', 'APPLIES_TO', 'DEPENDS_ON', 'RELATED_TO', 'REPLACES'] as const;

export interface RelationshipInput {
  fromKind: (typeof KINDS)[number];
  fromId: string;
  toKind: (typeof KINDS)[number];
  toId: string;
  relationType: (typeof RELATION_TYPES)[number];
  rationale?: string;
}

async function endpointVisible(client: PoolClient, kind: string, id: string): Promise<boolean> {
  if (kind === 'KNOWLEDGE') {
    return (await client.query('SELECT 1 FROM knowledge_items WHERE knowledge_id=$1', [id])).rowCount === 1;
  }
  return (await client.query('SELECT 1 FROM entities WHERE entity_id=$1', [id])).rowCount === 1;
}

export interface RelationshipResult {
  relationshipId: string;
  status: string;
  payloadHash: string;
}

export async function proposeRelationship(
  client: PoolClient,
  identity: Identity,
  input: RelationshipInput,
  idemKey: string,
): Promise<{ value: RelationshipResult; status: number; replayed: boolean }> {
  if (input.fromKind === input.toKind && input.fromId === input.toId) {
    fail('VALIDATION_ERROR', 'a relationship cannot point at itself');
  }
  if (!await endpointVisible(client, input.fromKind, input.fromId)
      || !await endpointVisible(client, input.toKind, input.toId)) {
    fail('NOT_FOUND', 'relationship endpoint not found');
  }
  const payloadHash = fingerprint({
    from: { kind: input.fromKind, id: input.fromId },
    to: { kind: input.toKind, id: input.toId },
    relationType: input.relationType,
  });
  const fp = fingerprint({ operation: 'propose_relationship', input });

  return withIdempotency(client, identity, idemKey, 'propose_relationship', fp, async () => {
    // The same relationship is never stored twice while it is live.
    const existing = await client.query(
      `SELECT relationship_id, status, payload_hash FROM knowledge_relationships
        WHERE organization_id=$1 AND from_kind=$2 AND from_id=$3 AND to_kind=$4 AND to_id=$5
          AND relation_type=$6 AND status <> 'REJECTED' LIMIT 1`,
      [identity.organizationId, input.fromKind, input.fromId, input.toKind, input.toId, input.relationType],
    );
    if (existing.rows[0]) {
      return {
        value: {
          relationshipId: String(existing.rows[0].relationship_id),
          status: String(existing.rows[0].status),
          payloadHash: String(existing.rows[0].payload_hash),
        },
        status: 200,
      };
    }

    const relationshipId = randomUUID();
    await client.query(
      `INSERT INTO knowledge_relationships(relationship_id, organization_id, from_kind, from_id,
          to_kind, to_id, relation_type, status, payload_hash, created_by_type, created_by_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'PROPOSED',$8,$9,$10)`,
      [relationshipId, identity.organizationId, input.fromKind, input.fromId, input.toKind, input.toId,
       input.relationType, payloadHash, identity.actorType, identity.actorId],
    );
    await audit(client, identity, 'relationship.proposed', relationshipId, payloadHash);
    return { value: { relationshipId, status: 'PROPOSED', payloadHash }, status: 201 };
  });
}

export async function listRelationships(
  client: PoolClient,
  filters: { fromKind?: string; fromId?: string; toKind?: string; toId?: string; relationTypes?: string[]; status?: string },
): Promise<unknown[]> {
  const result = await client.query(
    `SELECT relationship_id, from_kind, from_id, to_kind, to_id, relation_type, status,
            payload_hash, created_by_type, created_by_id, approved_by, created_at, updated_at
       FROM knowledge_relationships
      WHERE ($1::endpoint_kind IS NULL OR from_kind=$1)
        AND ($2::uuid IS NULL OR from_id=$2)
        AND ($3::endpoint_kind IS NULL OR to_kind=$3)
        AND ($4::uuid IS NULL OR to_id=$4)
        AND ($5::text[] IS NULL OR relation_type = ANY($5))
        AND ($6::text IS NULL OR status::text=$6)
      ORDER BY created_at DESC LIMIT 100`,
    [filters.fromKind ?? null, filters.fromId ?? null, filters.toKind ?? null, filters.toId ?? null,
     filters.relationTypes ?? null, filters.status ?? null],
  );
  return result.rows;
}

async function decide(
  client: PoolClient,
  identity: Identity,
  relationshipId: string,
  permission: string,
  status: 'APPROVED' | 'REJECTED',
): Promise<unknown> {
  if (identity.actorType !== 'USER') fail('FORBIDDEN', 'only human users may decide relationships');
  const allowed = await client.query(`SELECT has_permission($1, NULL) AS allowed`, [permission]);
  if (!allowed.rows[0]?.allowed) fail('FORBIDDEN', `${permission} permission required`);

  const row = await client.query(
    `SELECT relationship_id, status, payload_hash FROM knowledge_relationships
      WHERE relationship_id=$1 FOR UPDATE`,
    [relationshipId],
  );
  if (!row.rows[0]) fail('NOT_FOUND', 'relationship not found');
  if (row.rows[0].status !== 'PROPOSED') fail('CONFLICT', 'relationship already decided');

  await client.query(
    `UPDATE knowledge_relationships
        SET status=$1::relationship_status, approved_by=$2::uuid, updated_at=now()
      WHERE relationship_id=$3`,
    [status, status === 'APPROVED' ? identity.actorId : null, relationshipId],
  );
  await audit(client, identity, status === 'APPROVED' ? 'relationship.approved' : 'relationship.rejected',
    relationshipId, String(row.rows[0].payload_hash));
  return { relationshipId, status };
}

export function approveRelationship(client: PoolClient, identity: Identity, relationshipId: string): Promise<unknown> {
  return decide(client, identity, relationshipId, 'approve', 'APPROVED');
}

export function rejectRelationship(client: PoolClient, identity: Identity, relationshipId: string): Promise<unknown> {
  return decide(client, identity, relationshipId, 'review', 'REJECTED');
}

async function audit(client: PoolClient, identity: Identity, action: string, targetId: string, afterHash?: string): Promise<void> {
  await client.query(
    `INSERT INTO audit_events(organization_id, actor_type, actor_id, action, target_type, target_id, after_hash, request_id)
     VALUES ($1,$2,$3,$4,'RELATIONSHIP',$5,$6,$7)`,
    [identity.organizationId, identity.actorType, identity.actorId, action, targetId, afterHash ?? null, identity.requestId],
  );
}
