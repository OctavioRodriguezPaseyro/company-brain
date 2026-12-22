import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { Identity } from '../db.js';
import { ManualTextConnector } from '../connectors/manual.js';
import type { Connector, ConnectorContext } from '../connectors/types.js';
import { WebConnector } from '../connectors/web.js';
import { writeAuditEvent } from '../services/audit.js';
import { ingestSourceRevision } from '../services/ingestion.js';
import { submitExtractedProposal } from '../services/proposal-pipeline.js';
import type { Passage } from '../text.js';
import { DisabledExtractionProvider, type ExtractionProvider } from './candidates.js';
import { scanContent } from './scan.js';

export interface ProcessSourcePayload {
  sourceId: string;
  mode: 'manual' | 'web';
  content?: string;
  mimeType?: string;
  title?: string;
  externalRef?: string;
  seedUrls?: string[];
  allowedHosts?: string[];
  maxDepth?: number;
  maxPages?: number;
}

export interface ProcessSourceResult {
  sourceId: string;
  documents: number;
  newRevisions: number;
  duplicates: number;
  proposals: number;
  quarantined: number;
  extraction: 'disabled' | 'ran';
}

/** Deterministic UUID for proposal keys, so a retried job replays instead of duplicating. */
export function deterministicUuid(seed: string): string {
  const h = createHash('sha256').update(seed).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

interface SourceRow {
  source_id: string;
  workspace_id: string;
  url: string | null;
  title: string;
}

function buildConnector(payload: ProcessSourcePayload, source: SourceRow): Connector {
  if (payload.mode === 'web') {
    const seed = source.url;
    if (!seed) throw new Error('web source has no url');
    return new WebConnector({
      seedUrls: payload.seedUrls ?? [seed],
      allowedHosts: payload.allowedHosts ?? [new URL(seed).host],
      maxDepth: payload.maxDepth,
      maxPages: payload.maxPages,
    });
  }
  return new ManualTextConnector([{
    externalRef: payload.externalRef ?? `manual:${payload.sourceId}`,
    title: payload.title ?? source.title,
    content: payload.content ?? '',
    mimeType: payload.mimeType,
  }]);
}

/**
 * One job that runs a source through the whole pipeline: discover -> fetch ->
 * preserve revision -> scan -> (extract -> validate -> propose, when a provider
 * exists). With no AI provider the source is still ingested and parsed, and the
 * extraction step is recorded as disabled (OPS-015).
 */
export async function processSource(
  client: PoolClient,
  identity: Identity,
  payload: ProcessSourcePayload,
  deps: { connector?: Connector; extraction?: ExtractionProvider } = {},
): Promise<ProcessSourceResult> {
  const source = await client.query(
    'SELECT source_id, workspace_id, url, title FROM sources WHERE source_id=$1',
    [payload.sourceId],
  );
  const row = source.rows[0] as SourceRow | undefined;
  if (!row) throw new Error('source not found');

  const connector = deps.connector ?? buildConnector(payload, row);
  const extraction = deps.extraction ?? new DisabledExtractionProvider();
  const ctx: ConnectorContext = {
    organizationId: identity.organizationId,
    workspaceId: row.workspace_id,
    integrationId: '00000000-0000-4000-8000-000000000000',
    credentialsRef: 'secret://none',
    timeoutMs: 10_000,
    rateLimitPerMinute: 60,
    actorId: identity.actorId,
  };

  const result: ProcessSourceResult = {
    sourceId: payload.sourceId, documents: 0, newRevisions: 0, duplicates: 0,
    proposals: 0, quarantined: 0, extraction: extraction.id === 'disabled' ? 'disabled' : 'ran',
  };

  await connector.connect(ctx);
  try {
    for await (const ref of connector.discover(ctx)) {
      const fetched = await connector.fetch(ctx, ref);
      for (const doc of fetched.documents) {
        result.documents += 1;
        const passages: Passage[] = doc.passages.map((p) => ({
          passageId: p.passageId,
          text: p.text,
          ordinal: p.ordinal,
          locator: {
            charStart: p.locator.charStart ?? 0,
            charEnd: p.locator.charEnd ?? p.text.length,
            ...(p.locator.page !== undefined ? { page: p.locator.page } : {}),
            ...(p.locator.section !== undefined ? { section: p.locator.section } : {}),
          },
        }));
        const signals = scanContent(doc.extractedText);
        const ingested = await ingestSourceRevision(client, identity, {
          sourceId: payload.sourceId,
          rawBytes: doc.rawBytes,
          mimeType: doc.mimeType,
          extractedText: doc.extractedText,
          metadata: {
            connector: connector.id,
            externalRef: ref.externalRef,
            ...(signals.length ? { suspiciousSignals: signals } : {}),
          },
        });
        if (ingested.duplicate) {
          result.duplicates += 1;
          continue;
        }
        result.newRevisions += 1;
        if (extraction.id === 'disabled') continue;

        const candidates = await extraction.extract({
          sourceRevisionId: ingested.sourceRevisionId, passages, language: 'en',
        });
        for (const [index, candidate] of candidates.entries()) {
          await client.query('SAVEPOINT candidate');
          try {
            const proposal = await submitExtractedProposal(client, identity, {
              workspaceId: row.workspace_id,
              sourceRevisionId: ingested.sourceRevisionId,
              candidate,
              passages,
              idemKey: deterministicUuid(`${ingested.sourceRevisionId}:${index}`),
            });
            result.proposals += 1;
            if (proposal.status === 'QUARANTINED') result.quarantined += 1;
            await client.query('RELEASE SAVEPOINT candidate');
          } catch {
            await client.query('ROLLBACK TO SAVEPOINT candidate');
            await writeAuditEvent(client, identity, {
              action: 'extraction.candidate_rejected', targetType: 'SOURCE', targetId: payload.sourceId,
              metadata: { index },
            });
          }
        }
      }
    }
  } finally {
    await connector.disconnect();
  }

  if (extraction.id === 'disabled') {
    await writeAuditEvent(client, identity, {
      action: 'extraction.disabled', targetType: 'SOURCE', targetId: payload.sourceId,
    });
  }
  return result;
}
