import { createHash } from 'node:crypto';

/** RFC 8785-style canonical JSON for the field set used by CH-CANON-v1. */
export function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('non-finite number in canonical content');
    return Object.is(value, -0) ? '0' : JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
  }
  throw new Error(`unsupported canonical value: ${typeof value}`);
}

export interface CanonicalContent {
  title: string;
  content: string;
  structured: Record<string, unknown>;
  language: string;
  validFrom: string | null;
  validUntil: string | null;
  claims: Record<string, unknown>[];
  entityLinks: { entityId: string; role: string; ordinal: number }[];
}

export function contentHash(input: CanonicalContent): string {
  const canonical = {
    v: 'CH-CANON-v1',
    title: input.title,
    content: input.content,
    structured: input.structured,
    language: input.language,
    validFrom: input.validFrom,
    validUntil: input.validUntil,
    claims: [...input.claims].sort((a, b) => {
      const aa = canonicalJson(a);
      const bb = canonicalJson(b);
      return aa < bb ? -1 : aa > bb ? 1 : 0;
    }),
    entityLinks: [...input.entityLinks].sort(
      (a, b) => a.entityId.localeCompare(b.entityId) || a.role.localeCompare(b.role) || a.ordinal - b.ordinal,
    ),
  };
  return createHash('sha256').update(canonicalJson(canonical), 'utf8').digest('hex');
}

export function fingerprint(input: unknown): string {
  return createHash('sha256').update(canonicalJson(input), 'utf8').digest('hex');
}

export function sha256Hex(value: string | Uint8Array): string {
  return createHash('sha256').update(value).digest('hex');
}

export function tokenHash(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}
