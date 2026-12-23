export type ErrorCode =
  | 'UNAUTHENTICATED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'VALIDATION_ERROR'
  | 'CONFLICT'
  | 'STALE_REVISION'
  | 'IDEMPOTENCY_CONFLICT'
  | 'REVIEW_REQUIRED'
  | 'RATE_LIMITED'
  | 'QUOTA_EXCEEDED'
  | 'ORG_KILL_SWITCH'
  | 'AGENT_SUSPENDED'
  | 'PROVIDER_UNAVAILABLE'
  | 'INTERNAL_ERROR';

const STATUS: Record<ErrorCode, number> = {
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  VALIDATION_ERROR: 422,
  CONFLICT: 409,
  STALE_REVISION: 409,
  IDEMPOTENCY_CONFLICT: 409,
  REVIEW_REQUIRED: 202,
  RATE_LIMITED: 429,
  QUOTA_EXCEEDED: 429,
  ORG_KILL_SWITCH: 403,
  AGENT_SUSPENDED: 403,
  PROVIDER_UNAVAILABLE: 503,
  INTERNAL_ERROR: 500,
};

export class HttpError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly details: Record<string, unknown>;
  readonly retryable: boolean;

  constructor(code: ErrorCode, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.code = code;
    this.status = STATUS[code];
    this.details = details;
    this.retryable = code === 'RATE_LIMITED' || code === 'INTERNAL_ERROR';
  }
}

export function fail(code: ErrorCode, message: string, details?: Record<string, unknown>): never {
  throw new HttpError(code, message, details);
}
