import type { PoolClient } from 'pg';
import { fail } from '../errors.js';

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
