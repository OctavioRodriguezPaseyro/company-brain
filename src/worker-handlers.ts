import { verifyRevision } from './services/verification.js';
import { processSource } from './ingestion/pipeline.js';
import { scanContent, shouldQuarantine } from './ingestion/scan.js';
import type { EmbeddingProvider } from './services/embeddings.js';
import { storeEmbedding } from './services/embeddings.js';
import { ingestSourceRevision } from './services/ingestion.js';
import type { JobHandlers } from './services/jobs.js';

/**
 * Job handlers run as a SERVICE identity: they may create and verify knowledge
 * but never approve, quarantine or release it (09 §7).
 * Kept free of process side effects so tests exercise the real handlers.
 */
export function buildJobHandlers(deps: { embeddingProvider: EmbeddingProvider }): JobHandlers {
  const handlers: JobHandlers = new Map();

  handlers.set('ingest_source_revision', async (client, identity, job) => {
    const payload = job.payload as {
      sourceId?: unknown; content?: unknown; mimeType?: unknown;
      extractedText?: unknown; validAtSource?: unknown;
    };
    if (typeof payload.sourceId !== 'string' || typeof payload.content !== 'string') {
      throw new Error('invalid job payload: sourceId and content are required');
    }
    const extractedText = typeof payload.extractedText === 'string' ? payload.extractedText : undefined;
    // Signals are metadata only; they never grant or remove access (06 §9).
    const signals = extractedText ? scanContent(extractedText) : [];
    await ingestSourceRevision(client, identity, {
      sourceId: payload.sourceId,
      rawBytes: Buffer.from(payload.content, 'base64'),
      mimeType: typeof payload.mimeType === 'string' ? payload.mimeType : 'text/plain',
      extractedText,
      validAtSource: typeof payload.validAtSource === 'string' ? payload.validAtSource : null,
      metadata: signals.length
        ? { suspiciousSignals: signals, quarantineRecommended: shouldQuarantine(signals) }
        : {},
    });
  });

  handlers.set('process_source', async (client, identity, job) => {
    await processSource(client, identity, job.payload as unknown as Parameters<typeof processSource>[2]);
  });

  handlers.set('verify_revision', async (client, identity, job) => {
    const revisionId = (job.payload as { revisionId?: unknown }).revisionId;
    if (typeof revisionId !== 'string') throw new Error('invalid job payload: revisionId required');
    await verifyRevision(client, identity, revisionId);
  });

  handlers.set('embed_revision', async (client, identity, job) => {
    const revisionId = (job.payload as { revisionId?: unknown }).revisionId;
    if (typeof revisionId !== 'string') throw new Error('invalid job payload: revisionId required');
    // No provider configured: nothing to do, and the job does not fail.
    if (deps.embeddingProvider.id === 'disabled') return;
    const row = await client.query(
      `SELECT r.revision_id, r.content, i.workspace_id
         FROM knowledge_revisions r JOIN knowledge_items i ON i.knowledge_id = r.knowledge_id
        WHERE r.revision_id=$1 AND r.status='APPROVED' AND r.key_id IS NULL`,
      [revisionId],
    );
    // Sealed personal content is not embedded by a service identity (privacy).
    if (!row.rows[0]) return;
    const [vector] = await deps.embeddingProvider.embed([String(row.rows[0].content)]);
    await storeEmbedding(client, identity, {
      revisionId,
      workspaceId: String(row.rows[0].workspace_id),
      model: deps.embeddingProvider.model,
      vector: vector!,
    });
  });

  return handlers;
}
