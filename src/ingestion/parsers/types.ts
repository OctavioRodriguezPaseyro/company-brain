export interface ParsedPage {
  /** 1-based page number. */
  page: number;
  text: string;
}

export interface ParsedDocument {
  mimeType: string;
  pages: ParsedPage[];
  /** Concatenated page text, normalized by the caller. */
  text: string;
}

export interface ParserLimits {
  maxBytes: number;
  maxPages: number;
  timeoutMs: number;
}

export const DEFAULT_PARSER_LIMITS: ParserLimits = {
  maxBytes: 50 * 1024 * 1024,
  maxPages: 500,
  timeoutMs: 10_000,
};

export interface DocumentParser {
  readonly id: string;
  supports(mimeType: string): boolean;
  /** Parses already size-checked bytes; throws ParserFailure on any problem. */
  parse(bytes: Uint8Array, mimeType: string, limits: ParserLimits): Promise<ParsedDocument>;
}
