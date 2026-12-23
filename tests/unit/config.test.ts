import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';

const base = { DATABASE_URL: 'postgres://example/db' };

describe('deployment configuration', () => {
  it('requires the organization id instead of inventing a random one', () => {
    expect(() => loadConfig(base)).toThrow(/COMPANY_BRAIN_ORG_ID/);
  });

  it('accepts an explicit organization id', () => {
    const config = loadConfig({ ...base, COMPANY_BRAIN_ORG_ID: '11111111-2222-4222-8222-333333333333' });
    expect(config.organizationId).toBe('11111111-2222-4222-8222-333333333333');
  });
});
