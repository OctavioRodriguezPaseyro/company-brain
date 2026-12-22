import { ParserFailure } from './errors.js';
import { assertMimeMatches, sniffMime } from './mime.js';
import { PdfToTextParser } from './pdf.js';
import { TextParser } from './text.js';
import { DEFAULT_PARSER_LIMITS, type DocumentParser, type ParsedDocument, type ParserLimits } from './types.js';

export class ParserRegistry {
  private readonly parsers: DocumentParser[];

  constructor(parsers: DocumentParser[]) {
    this.parsers = parsers;
  }

  /** Best available adapters for this deployment. */
  static async default(): Promise<ParserRegistry> {
    const parsers: DocumentParser[] = [new TextParser()];
    if (await PdfToTextParser.isAvailable()) parsers.push(new PdfToTextParser());
    return new ParserRegistry(parsers);
  }

  forMime(mimeType: string): DocumentParser | null {
    return this.parsers.find((parser) => parser.supports(mimeType)) ?? null;
  }
}

/**
 * Entry point for stage 4 (extract): magic-byte verification first, size limit
 * before any parser runs, then the adapter for the detected type.
 */
export async function parseDocument(
  bytes: Uint8Array,
  declaredMime: string,
  options: { limits?: ParserLimits; registry?: ParserRegistry } = {},
): Promise<ParsedDocument> {
  const limits = options.limits ?? DEFAULT_PARSER_LIMITS;
  if (bytes.byteLength === 0) throw new ParserFailure('UNSUPPORTED_MIME', 'empty document');
  if (bytes.byteLength > limits.maxBytes) throw new ParserFailure('LIMIT_EXCEEDED', 'document too large');
  const sniffed = sniffMime(bytes);
  assertMimeMatches(declaredMime, sniffed);
  const registry = options.registry ?? await ParserRegistry.default();
  const parser = registry.forMime(sniffed);
  if (!parser) throw new ParserFailure('UNSUPPORTED_MIME', `no parser available for ${sniffed}`);
  return parser.parse(bytes, sniffed, limits);
}

export { ParserFailure } from './errors.js';
export { sniffMime, assertMimeMatches } from './mime.js';
export { TextParser } from './text.js';
export { PdfToTextParser } from './pdf.js';
export * from './types.js';
