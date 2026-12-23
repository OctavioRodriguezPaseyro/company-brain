import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { Identity } from '../db.js';
import { fail } from '../errors.js';
import { ingestSourceRevision } from './ingestion.js';
import { enqueueJob } from './jobs.js';

/**
 * Manual source entry: a new source per upload (identity `manual:<uuid>`,
 * 06 §2.1) plus its first immutable revision through the shared pipeline.
 */
export async function createManualSource(
  client: PoolClient,
  identity: Identity,
  input: { workspaceId: string; title: string; content: string; mimeType?: string },
): Promise<{ sourceId: string; sourceRevisionId: string; contentHash: string }> {
  const may = await client.query(`SELECT has_permission('create', $1) AS allowed`, [input.workspaceId]);
  if (!may.rows[0]?.allowed) fail('FORBIDDEN', 'create permission required');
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

/** Source health: revision history, latest state and (for audit roles) recent jobs. */
export async function getSourceHealth(client: PoolClient, sourceId: string): Promise<unknown> {
  const source = await client.query(
    `SELECT source_id, workspace_id, kind, title, url, status, created_at, updated_at
       FROM sources WHERE source_id=$1`,
    [sourceId],
  );
  const row = source.rows[0];
  if (!row) fail('NOT_FOUND', 'source not found');

  const revisions = await client.query(
    `SELECT source_revision_id, revision_number, mime_type, byte_size, status, fetched_at,
            extracted_text_hash IS NOT NULL AS has_extracted_text
       FROM source_revisions WHERE source_id=$1 ORDER BY revision_number DESC`,
    [sourceId],
  );

  let jobs: unknown[] = [];
  const mayAudit = await client.query(`SELECT has_permission('audit', $1) AS allowed`, [row.workspace_id]);
  if (mayAudit.rows[0]?.allowed) {
    jobs = (await client.query(
      `SELECT job_id, kind, status, attempts, last_error, created_at, finished_at
         FROM jobs WHERE payload->>'sourceId' = $1 ORDER BY created_at DESC LIMIT 10`,
      [sourceId],
    )).rows;
  }

  return {
    ...row,
    revisionCount: revisions.rowCount,
    latestRevision: revisions.rows[0] ?? null,
    revisions: revisions.rows,
    jobs,
  };
}

/** Enqueues a web-source recrawl; at most one refresh per source per minute. */
export async function requestSourceRefresh(
  client: PoolClient,
  identity: Identity,
  sourceId: string,
): Promise<{ jobId: string; created: boolean; sourceId: string }> {
  const source = await client.query(`SELECT source_id, workspace_id, kind, url, status FROM sources WHERE source_id=$1`, [sourceId]);
  const row = source.rows[0];
  if (!row) fail('NOT_FOUND', 'source not found');
  if (row.kind !== 'WEB') fail('VALIDATION_ERROR', 'only web sources can be refreshed');
  if (row.status !== 'ACTIVE') fail('CONFLICT', 'source is not active');
  const mayManage = await client.query(`SELECT has_permission('audit', $1) AS allowed`, [row.workspace_id]);
  if (!mayManage.rows[0]?.allowed) fail('FORBIDDEN', 'source refresh requires a source manager role');

  const bucket = Math.floor(Date.now() / 60_000);
  const queued = await enqueueJob(client, identity, 'process_source', {
    sourceId, workspaceId: row.workspace_id, mode: 'web', seedUrls: row.url ? [row.url] : undefined,
  }, { idempotencyKey: `source_refresh:${sourceId}:${bucket}` });
  return { ...queued, sourceId };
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
