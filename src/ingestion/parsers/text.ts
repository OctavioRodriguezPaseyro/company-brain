import { ParserFailure } from './errors.js';
import type { DocumentParser, ParsedDocument, ParserLimits } from './types.js';

/** Plain text: UTF-8 only, one logical page, no scripting. */
export class TextParser implements DocumentParser {
  readonly id = 'text';

  supports(mimeType: string): boolean {
    return mimeType === 'text/plain' || mimeType === 'text/markdown';
  }

  async parse(bytes: Uint8Array, mimeType: string, limits: ParserLimits): Promise<ParsedDocument> {
    if (bytes.byteLength > limits.maxBytes) throw new ParserFailure('LIMIT_EXCEEDED', 'document too large');
    if (bytes.includes(0)) throw new ParserFailure('INVALID_ENCODING', 'binary content in text document');
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      throw new ParserFailure('INVALID_ENCODING', 'document is not valid UTF-8');
    }
    return { mimeType, pages: [{ page: 1, text }], text };
  }
}
