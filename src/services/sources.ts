import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { Identity } from '../db.js';
import { ingestSourceRevision } from './ingestion.js';

/**
 * Manual source entry: a new source per upload (identity `manual:<uuid>`,
 * 06 §2.1) plus its first immutable revision through the shared pipeline.
 */
export async function createManualSource(
  client: PoolClient,
  identity: Identity,
  input: { workspaceId: string; title: string; content: string; mimeType?: string },
): Promise<{ sourceId: string; sourceRevisionId: string; contentHash: string }> {
  const source = await client.query(
    `INSERT INTO sources(organization_id, workspace_id, kind, external_ref, title, default_authority,
        created_by_type, created_by_id)
     VALUES ($1,$2,'MANUAL',$3,$4,'UNVERIFIED_MANUAL',$5,$6) RETURNING source_id`,
    [identity.organizationId, input.workspaceId, `manual:${randomUUID()}`, input.title,
     identity.actorType, identity.actorId],
  );
  const sourceId = String(source.rows[0].source_id);
  const revision = await ingestSourceRevision(client, identity, {
    sourceId,
    rawBytes: Buffer.from(input.content, 'utf8'),
    mimeType: input.mimeType ?? 'text/plain',
    extractedText: input.content,
  });
  return { sourceId, sourceRevisionId: revision.sourceRevisionId, contentHash: revision.rawContentHash };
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
