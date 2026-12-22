/**
 * Connector contract (normative, docs/design/06 §2).
 *
 * Connectors are untrusted adapters: they never import the knowledge domain,
 * never emit review decisions and never touch the database. They return
 * normalized documents; the pipeline owns hashing, persistence and proposals.
 */

export type ConnectorErrorCode =
  | 'NOT_FOUND' | 'GONE' | 'RATE_LIMITED' | 'UNAUTHENTICATED' | 'TIMEOUT' | 'INVALID_CONTENT';

export interface ConnectorCapabilities {
  read: boolean;
  incrementalSync: boolean;
  incrementalFetch: false | 'cursor' | 'hash' | 'modifiedAt';
  supportsDeletionDetection: boolean;
  maxPageSize: number;
}

export interface ConnectorContext {
  organizationId: string;
  workspaceId: string;
  integrationId: string;
  /** Secret-manager handle, never a secret. */
  credentialsRef: string;
  timeoutMs: number;
  rateLimitPerMinute: number;
  /** SERVICE identity. */
  actorId: string;
}

export type SourceKind = 'WEB' | 'DOCUMENT' | 'CONVERSATION' | 'APPLICATION' | 'MANUAL';

export interface SourceRef {
  /** Stable identifier at the origin. */
  externalRef: string;
  kind: SourceKind;
  /** URL, file path, channel id, API path. */
  locator: string;
  metadata?: Record<string, unknown>;
}

export interface OriginRevisionFacts {
  etag?: string;
  lastModified?: string;
  /** SHA-256 of the bytes fetched by the connector. */
  sourceBytesHash?: string;
  fetchedAt: string;
  validAtSource?: string | null;
}

export interface RevisionRef {
  externalRef: string;
  fetchedAt: string;
  etag?: string;
  lastModified?: string;
}

export interface ConnectorError {
  code: ConnectorErrorCode;
  retryable: boolean;
  retryAfterMs?: number;
  /** No secrets and no raw content. */
  safeMessage: string;
}

export interface NormalizedLocator {
  page?: number;
  section?: string;
  charStart?: number;
  charEnd?: number;
  cell?: string;
  timestamp?: string;
}

export interface NormalizedPassage {
  /** Stable within the source revision. */
  passageId: string;
  /** NFC normalized, CRLF -> LF. */
  text: string;
  ordinal: number;
  locator: NormalizedLocator;
  language?: string;
  /** Extraction quality only, never P(truth). */
  confidence?: number;
}

export interface NormalizedDocument {
  source: SourceRef;
  revision: RevisionRef;
  /** Persisted inline to source_revisions.raw_bytes in the MVP. */
  rawBytes: Uint8Array;
  mimeType: string;
  extractedText: string;
  /** SHA-256 of the canonicalized extracted text. */
  extractedTextHash: string;
  passages: NormalizedPassage[];
  metadata: Record<string, unknown>;
  deletionDetected: boolean;
}

export interface FetchResult {
  documents: NormalizedDocument[];
  nextCursor?: string;
}

export interface Connector {
  readonly id: string;
  readonly capabilities: ConnectorCapabilities;
  connect(ctx: ConnectorContext): Promise<void>;
  discover(ctx: ConnectorContext): AsyncIterable<SourceRef>;
  getRevision(ctx: ConnectorContext, ref: SourceRef): Promise<OriginRevisionFacts>;
  fetch(ctx: ConnectorContext, ref: SourceRef, cursor?: string): Promise<FetchResult>;
  normalize(ctx: ConnectorContext, raw: unknown, ref: SourceRef): Promise<NormalizedDocument>;
  detectDeletion(ctx: ConnectorContext, ref: SourceRef): Promise<boolean>;
  disconnect(): Promise<void>;
}
