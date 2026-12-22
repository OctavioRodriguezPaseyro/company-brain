import { createHash } from 'node:crypto';
import { normalizeText, segmentPassages, textHash } from '../text.js';
import { ConnectorFailure } from './errors.js';
import type {
  Connector, ConnectorContext, FetchResult, NormalizedDocument, OriginRevisionFacts, SourceRef,
} from './types.js';

export interface ManualEntry {
  externalRef: string;
  title: string;
  content: string;
  mimeType?: string;
}

/**
 * Manual / plain-text connector: explicit user entries, hashed by content.
 * It holds no database handle and emits only normalized documents.
 */
export class ManualTextConnector implements Connector {
  readonly id = 'manual-text';
  readonly capabilities = {
    read: true,
    incrementalSync: false,
    incrementalFetch: false as const,
    supportsDeletionDetection: false,
    maxPageSize: 100,
  };

  private readonly entries = new Map<string, ManualEntry>();
  private readonly deletions = new Set<string>();

  constructor(entries: ManualEntry[]) {
    for (const entry of entries) this.entries.set(entry.externalRef, entry);
  }

  markDeleted(externalRef: string): void {
    this.deletions.add(externalRef);
  }

  async connect(_ctx: ConnectorContext): Promise<void> {}

  async *discover(_ctx: ConnectorContext): AsyncIterable<SourceRef> {
    for (const entry of this.entries.values()) {
      yield { externalRef: entry.externalRef, kind: 'MANUAL', locator: entry.title };
    }
  }

  async getRevision(_ctx: ConnectorContext, ref: SourceRef): Promise<OriginRevisionFacts> {
    const entry = this.require(ref);
    return {
      sourceBytesHash: createHash('sha256').update(entry.content, 'utf8').digest('hex'),
      fetchedAt: new Date().toISOString(),
    };
  }

  async fetch(ctx: ConnectorContext, ref: SourceRef, _cursor?: string): Promise<FetchResult> {
    const entry = this.require(ref);
    return { documents: [await this.normalize(ctx, entry, ref)] };
  }

  async normalize(_ctx: ConnectorContext, raw: unknown, ref: SourceRef): Promise<NormalizedDocument> {
    const entry = raw as ManualEntry;
    const extractedText = normalizeText(entry.content);
    return {
      source: ref,
      revision: { externalRef: ref.externalRef, fetchedAt: new Date().toISOString() },
      rawBytes: Buffer.from(entry.content, 'utf8'),
      mimeType: entry.mimeType ?? 'text/plain',
      extractedText,
      extractedTextHash: textHash(extractedText),
      passages: segmentPassages(extractedText),
      metadata: { title: entry.title },
      deletionDetected: this.deletions.has(ref.externalRef),
    };
  }

  async detectDeletion(_ctx: ConnectorContext, ref: SourceRef): Promise<boolean> {
    return this.deletions.has(ref.externalRef);
  }

  async disconnect(): Promise<void> {}

  private require(ref: SourceRef): ManualEntry {
    const entry = this.entries.get(ref.externalRef);
    if (!entry) throw new ConnectorFailure('NOT_FOUND', 'manual entry not found');
    return entry;
  }
}
