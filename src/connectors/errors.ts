import type { ConnectorError, ConnectorErrorCode } from './types.js';

const RETRYABLE: Record<ConnectorErrorCode, boolean> = {
  NOT_FOUND: false,
  GONE: false,
  RATE_LIMITED: true,
  UNAUTHENTICATED: false,
  TIMEOUT: true,
  INVALID_CONTENT: false,
};

/** Typed, safe connector failure. Never carries raw content or secrets. */
export class ConnectorFailure extends Error implements ConnectorError {
  readonly code: ConnectorErrorCode;
  readonly retryable: boolean;
  readonly retryAfterMs?: number;
  readonly safeMessage: string;

  constructor(code: ConnectorErrorCode, safeMessage: string, options: { retryAfterMs?: number } = {}) {
    super(safeMessage);
    this.name = 'ConnectorFailure';
    this.code = code;
    this.retryable = RETRYABLE[code];
    this.retryAfterMs = options.retryAfterMs;
    this.safeMessage = safeMessage;
  }
}

/** Maps any thrown value to the safe taxonomy without leaking its message. */
export function toConnectorError(error: unknown): ConnectorError {
  if (error instanceof ConnectorFailure) {
    return { code: error.code, retryable: error.retryable, retryAfterMs: error.retryAfterMs, safeMessage: error.safeMessage };
  }
  return { code: 'INVALID_CONTENT', retryable: false, safeMessage: 'connector failed' };
}
