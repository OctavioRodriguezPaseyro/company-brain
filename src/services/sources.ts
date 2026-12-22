import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { Identity } from '../db.js';

export async function createManualSource(
  client: PoolClient,
  identity: Identity,
  input: { workspaceId: string; title: string; content: string; mimeType?: string },
): Promise<{ sourceId: string; sourceRevisionId: string; contentHash: string }> {
  const contentHash = createHash('sha256').update(input.content, 'utf8').digest('hex');
  const source = await client.query(
    `INSERT INTO sources(organization_id, workspace_id, kind, external_ref, title, default_authority, created_by_id)
     VALUES ($1,$2,'MANUAL',$3,$4,'UNVERIFIED_MANUAL',$5) RETURNING source_id`,
    [identity.organizationId, input.workspaceId, `manual:${contentHash.slice(0, 24)}`, input.title, identity.actorId],
  );
  const sourceId = String(source.rows[0].source_id);
  const revision = await client.query(
    `INSERT INTO source_revisions(organization_id, source_id, revision_number, raw_content_hash,
        raw_bytes, mime_type, byte_size, extracted_text_hash, status)
     VALUES ($1,$2,1,$3,$4,$5,$6,$7,'CURRENT') RETURNING source_revision_id`,
    [identity.organizationId, sourceId, contentHash, Buffer.from(input.content, 'utf8'),
     input.mimeType ?? 'text/plain', Buffer.byteLength(input.content, 'utf8'), contentHash],
  );
  return { sourceId, sourceRevisionId: String(revision.rows[0].source_revision_id), contentHash };
}

export async function listSources(client: PoolClient): Promise<unknown[]> {
  const result = await client.query(
    `SELECT s.source_id, s.title, s.kind, s.status, s.created_at,
            count(sr.source_revision_id)::int AS revision_count
       FROM sources s LEFT JOIN source_revisions sr ON sr.source_id=s.source_id
      GROUP BY s.source_id ORDER BY s.created_at DESC`,
  );
  return result.rows;
}
