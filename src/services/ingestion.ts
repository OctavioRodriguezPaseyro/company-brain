import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { Identity } from '../db.js';
import { fail } from '../errors.js';
import { sha256Hex } from '../hash.js';
import { TEXT_NORMALIZATION_VERSION, textHash } from '../text.js';
import { writeAuditEvent } from './audit.js';

const RAW_NORMALIZATION = 'RAW-v1';

export interface IngestRevisionInput {
  sourceId: string;
  rawBytes: Uint8Array;
  mimeType: string;
  extractedText?: string;
  validAtSource?: string | null;
  metadata?: Record<string, unknown>;
}

export interface IngestRevisionResult {
  sourceRevisionId: string;
  revisionNumber: number;
  rawContentHash: string;
  extractedTextHash: string | null;
  duplicate: boolean;
}

/**
 * Stage 2-3 of the ingestion pipeline (06 §4): the pipeline -- never the
 * connector -- hashes raw bytes and decides whether a new immutable revision
 * exists. Byte-identical input is an idempotent no-op.
 */
export async function ingestSourceRevision(
  client: PoolClient,
  identity: Identity,
  input: IngestRevisionInput,
): Promise<IngestRevisionResult> {
  if (input.rawBytes.byteLength === 0) {
    fail('VALIDATION_ERROR', 'empty content', { fieldErrors: [{ field: 'rawBytes', code: 'invalid_value' }] });
  }
  // Serialize ingestion per source: revision numbering and supersession are
  // read-then-write, and a concurrent duplicate must not supersede the winner.
  await client.query(`SELECT pg_advisory_xact_lock(hashtext('ingest:' || $1::text))`, [input.sourceId]);
  const source = await client.query(
    `SELECT source_id, workspace_id, status FROM sources WHERE source_id=$1`,
    [input.sourceId],
  );
  if (!source.rows[0]) fail('NOT_FOUND', 'source not found');
  if (source.rows[0].status !== 'ACTIVE') fail('CONFLICT', 'source is not active');

  const rawContentHash = sha256Hex(input.rawBytes);
  const extractedHash = input.extractedText === undefined ? null : textHash(input.extractedText);

  const existing = await client.query(
    `SELECT source_revision_id, revision_number FROM source_revisions
      WHERE source_id=$1 AND raw_content_hash=$2 AND normalization_version=$3`,
    [input.sourceId, rawContentHash, RAW_NORMALIZATION],
  );
  if (existing.rows[0]) {
    await writeAuditEvent(client, identity, {
      action: 'ingest.duplicate', targetType: 'SOURCE', targetId: input.sourceId, afterHash: rawContentHash,
    });
    return {
      sourceRevisionId: String(existing.rows[0].source_revision_id),
      revisionNumber: Number(existing.rows[0].revision_number),
      rawContentHash,
      extractedTextHash: extractedHash,
      duplicate: true,
    };
  }

  const next = await client.query(
    `SELECT coalesce(max(revision_number), 0) + 1 AS n FROM source_revisions WHERE source_id=$1`,
    [input.sourceId],
  );
  const revisionNumber = Number(next.rows[0].n);

  // A source has at most one CURRENT revision; older ones stay immutable.
  const previous = await client.query(
    `UPDATE source_revisions SET status='SUPERSEDED'
      WHERE source_id=$1 AND status='CURRENT' RETURNING source_revision_id`,
    [input.sourceId],
  );

  const sourceRevisionId = randomUUID();
  try {
    await client.query(
      `INSERT INTO source_revisions(source_revision_id, organization_id, source_id, revision_number,
          raw_content_hash, normalization_version, raw_bytes, mime_type, byte_size,
          extracted_text_hash, valid_at_source, metadata)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb)`,
      [sourceRevisionId, identity.organizationId, input.sourceId, revisionNumber, rawContentHash,
       RAW_NORMALIZATION, Buffer.from(input.rawBytes), input.mimeType, input.rawBytes.byteLength,
       extractedHash, input.validAtSource ?? null, JSON.stringify(input.metadata ?? {})],
    );
  } catch (error) {
    // Concurrent identical ingest: the unique key decides the winner.
    if ((error as { code?: string }).code === '23505') {
      const winner = await client.query(
        `SELECT source_revision_id, revision_number FROM source_revisions
          WHERE source_id=$1 AND raw_content_hash=$2 AND normalization_version=$3`,
        [input.sourceId, rawContentHash, RAW_NORMALIZATION],
      );
      return {
        sourceRevisionId: String(winner.rows[0].source_revision_id),
        revisionNumber: Number(winner.rows[0].revision_number),
        rawContentHash,
        extractedTextHash: extractedHash,
        duplicate: true,
      };
    }
    throw error;
  }

  // Source changed is not falsity: evidence needs reverification, knowledge stays (06 §8).
  if (previous.rows.length > 0) {
    const invalidated = await client.query(
      `UPDATE knowledge_evidence SET status='REQUIRES_VERIFICATION'
        WHERE source_revision_id = ANY($1::uuid[]) AND status='ACTIVE' RETURNING evidence_id`,
      [previous.rows.map((row) => row.source_revision_id)],
    );
    if ((invalidated.rowCount ?? 0) > 0) {
      await writeAuditEvent(client, identity, {
        action: 'evidence.requires_verification', targetType: 'SOURCE', targetId: input.sourceId,
        afterHash: rawContentHash, metadata: { evidenceCount: invalidated.rowCount },
      });
    }
  }

  await writeAuditEvent(client, identity, {
    action: 'source.revision_created', targetType: 'SOURCE', targetId: input.sourceId,
    afterHash: rawContentHash, metadata: { revisionNumber, textNormalization: TEXT_NORMALIZATION_VERSION },
  });
  return { sourceRevisionId, revisionNumber, rawContentHash, extractedTextHash: extractedHash, duplicate: false };
}
