import { ParserFailure } from './errors.js';

/**
 * Content type by magic bytes, never by file extension (06 §2.3).
 * Returns application/octet-stream when nothing safer is known.
 */
export function sniffMime(bytes: Uint8Array): string {
  if (bytes.length >= 5) {
    const head = Buffer.from(bytes.subarray(0, 5)).toString('latin1');
    if (head === '%PDF-') return 'application/pdf';
  }
  if (bytes.includes(0)) return 'application/octet-stream';
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return 'text/plain';
  } catch {
    return 'application/octet-stream';
  }
}

/**
 * The declared type must agree with what the bytes are. A text declaration is
 * accepted for any decodable bytes; a document type must match exactly.
 */
export function assertMimeMatches(declared: string, sniffed: string): void {
  const normalized = declared.split(';')[0]!.trim().toLowerCase();
  if (sniffed === 'application/octet-stream') {
    throw new ParserFailure('UNSUPPORTED_MIME', 'unrecognized content type');
  }
  if (normalized === sniffed) return;
  // Text has no magic bytes: any text/* declaration is fine for UTF-8 text.
  if (sniffed === 'text/plain' && normalized.startsWith('text/')) return;
  throw new ParserFailure('MIME_MISMATCH', `declared ${normalized} but content is ${sniffed}`);
}
