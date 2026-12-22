export type ParserErrorCode =
  | 'UNSUPPORTED_MIME'
  | 'MIME_MISMATCH'
  | 'INVALID_ENCODING'
  | 'NO_TEXT_LAYER'
  | 'ENCRYPTED'
  | 'PARSE_FAILED'
  | 'LIMIT_EXCEEDED'
  | 'TIMEOUT';

/** Safe parser failure: never carries document content. */
export class ParserFailure extends Error {
  readonly code: ParserErrorCode;

  constructor(code: ParserErrorCode, message: string) {
    super(message);
    this.name = 'ParserFailure';
    this.code = code;
  }
}
