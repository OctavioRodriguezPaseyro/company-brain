import type { PoolClient } from 'pg';
import type { Identity } from '../db.js';
import { fail } from '../errors.js';
import { writeAuditEvent } from './audit.js';

export type Resolution = { status: 'RESOLVED'; entityId: string } | { status: 'AMBIGUOUS' | 'UNRESOLVED' };

export async function resolveAlias(
  client: PoolClient,
  alias: string,
  language: string | null,
  workspaceId: string | null,
): Promise<Resolution> {
  const result = await client.query('SELECT resolve_alias($1,$2,$3) AS resolution', [alias, language, workspaceId]);
  const raw = String(result.rows[0]?.resolution ?? 'UNRESOLVED');
  if (raw.startsWith('RESOLVED:')) return { status: 'RESOLVED', entityId: raw.slice(9) };
  if (raw === 'AMBIGUOUS') return { status: 'AMBIGUOUS' };
  return { status: 'UNRESOLVED' };
}

export async function requireResolved(
  client: PoolClient,
  alias: string,
  field: string,
  language: string,
  workspaceId: string,
): Promise<string> {
  const resolution = await resolveAlias(client, alias, language, workspaceId);
  if (resolution.status === 'RESOLVED') return resolution.entityId;
  if (resolution.status === 'AMBIGUOUS') {
    fail('VALIDATION_ERROR', 'ambiguous entity alias', { fieldErrors: [{ field, code: 'ambiguous_subject' }] });
  }
  fail('VALIDATION_ERROR', 'unresolved entity alias', { fieldErrors: [{ field, code: 'alias_unresolved' }] });
}

export async function createEntity(
  client: PoolClient,
  organizationId: string,
  workspaceId: string,
  type: string,
  canonicalName: string,
  actorId: string,
  alias?: string,
): Promise<string> {
  const may = await client.query(`SELECT has_permission('curate', $1) AS allowed`, [workspaceId]);
  if (!may.rows[0]?.allowed) fail('FORBIDDEN', 'curate permission required');
  const result = await client.query(
    `INSERT INTO entities(organization_id, workspace_id, type, canonical_name, created_by_id)
     VALUES ($1,$2,$3,$4,$5) RETURNING entity_id`,
    [organizationId, workspaceId, type, canonicalName, actorId],
  );
  const entityId = String(result.rows[0].entity_id);
  if (alias) {
    await client.query(
      `INSERT INTO entity_aliases(organization_id, entity_id, alias, alias_hash, alias_type, language, created_by_id)
       VALUES ($1,$2,$3,encode(digest(convert_to(canonical_alias($3),'UTF8'),'sha256'),'hex'),'NAME','en',$4)`,
      [organizationId, entityId, alias, actorId],
    );
  }
  return entityId;
}

export async function listEntities(client: PoolClient): Promise<unknown[]> {
  const result = await client.query(
    `SELECT entity_id, type, canonical_name, status FROM entities WHERE status='ACTIVE' ORDER BY canonical_name`,
  );
  return result.rows;
}

/** Open ambiguity records, grouped by the alias that caused them. */
export async function listAmbiguities(client: PoolClient): Promise<unknown[]> {
  const result = await client.query(
    `SELECT c.alias_hash, c.raw_alias, min(c.created_at) AS first_seen,
            jsonb_agg(jsonb_build_object(
              'candidateId', c.candidate_id, 'entityId', c.candidate_entity_id,
              'entityName', e.canonical_name, 'entityType', e.type) ORDER BY e.canonical_name) AS candidates
       FROM entity_resolution_candidates c
       JOIN entities e ON e.entity_id = c.candidate_entity_id
      WHERE c.status = 'OPEN'
      GROUP BY c.alias_hash, c.raw_alias
      ORDER BY first_seen DESC
      LIMIT 100`,
  );
  return result.rows;
}

/**
 * Closes every open candidate for an alias: resolved to one entity, or
 * dismissed. It never merges entities - a curator decides, a human reviews.
 */
export async function decideAmbiguity(
  client: PoolClient,
  identity: Identity,
  aliasHash: string,
  decision: { entityId: string } | { dismiss: true },
): Promise<{ aliasHash: string; status: 'RESOLVED' | 'DISMISSED' }> {
  const candidates = await client.query(
    `SELECT workspace_id FROM entity_resolution_candidates WHERE alias_hash=$1 AND status='OPEN' LIMIT 1`,
    [aliasHash],
  );
  if (!candidates.rows[0]) fail('NOT_FOUND', 'no open ambiguity for this alias');
  const allowed = await client.query(`SELECT has_permission('curate', $1) AS allowed`, [candidates.rows[0].workspace_id]);
  if (!allowed.rows[0]?.allowed) fail('FORBIDDEN', 'curate permission required');

  const resolved = 'entityId' in decision;
  if (resolved) {
    const exists = await client.query(`SELECT 1 FROM entities WHERE entity_id=$1`, [decision.entityId]);
    if (exists.rowCount === 0) fail('NOT_FOUND', 'entity not found');
  }
  await client.query(
    `UPDATE entity_resolution_candidates
        SET status=$1, resolved_to=$2, reviewed_by=$3
      WHERE alias_hash=$4 AND status='OPEN'`,
    [resolved ? 'RESOLVED' : 'DISMISSED', resolved ? decision.entityId : null, identity.actorId, aliasHash],
  );
  await writeAuditEvent(client, identity, {
    action: resolved ? 'entity.candidate_resolved' : 'entity.candidate_dismissed',
    targetType: 'ENTITY_RESOLUTION',
    metadata: resolved ? { aliasHash, entityId: decision.entityId } : { aliasHash },
  });
  return { aliasHash, status: resolved ? 'RESOLVED' : 'DISMISSED' };
}
