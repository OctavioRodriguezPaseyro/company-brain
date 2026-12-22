import { describe, expect, it } from 'vitest';
import { canonicalJson, contentHash } from '../../src/hash.js';

const base = {
  title: 'Title',
  content: 'Content',
  structured: { b: 2, a: 1 },
  language: 'en',
  validFrom: null,
  validUntil: null,
  claims: [
    { subjectEntityId: 'b', predicate: 'p' },
    { subjectEntityId: 'a', predicate: 'p' },
  ],
  entityLinks: [
    { entityId: 'b', role: 'SUBJECT', ordinal: 1 },
    { entityId: 'a', role: 'SUBJECT', ordinal: 0 },
  ],
};

describe('CH-CANON-v1 content hash', () => {
  it('is deterministic and key-order independent', () => {
    expect(contentHash(base)).toBe(contentHash({ ...base, structured: { a: 1, b: 2 } }));
  });

  it('is independent of claim and entity-link order', () => {
    expect(contentHash(base)).toBe(contentHash({
      ...base,
      claims: [...base.claims].reverse(),
      entityLinks: [...base.entityLinks].reverse(),
    }));
  });

  it('changes when semantic content changes', () => {
    expect(contentHash(base)).not.toBe(contentHash({ ...base, content: 'Other' }));
    expect(contentHash(base)).not.toBe(contentHash({ ...base, validFrom: '2025-01-01T00:00:00Z' }));
    expect(contentHash(base)).not.toBe(contentHash({ ...base, claims: [{ subjectEntityId: 'a', predicate: 'q' }] }));
  });

  it('canonicalizes JSON per RFC 8785-style rules', () => {
    expect(canonicalJson({ z: 1, a: [true, null, 'x'] })).toBe('{"a":[true,null,"x"],"z":1}');
    expect(canonicalJson({ a: undefined, b: 2 })).toBe('{"b":2}');
    expect(canonicalJson(-0)).toBe('0');
    expect(() => canonicalJson(Number.NaN)).toThrow();
  });
});
