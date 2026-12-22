import { describe, expect, it } from 'vitest';
import {
  MEMBER_TOKEN, api, createWorkspace, OTHER_ORG_ID, OWNER_TOKEN, seedActor,
} from './helpers.js';

describe('AC-2 authentication boundary', () => {
  it('rejects requests without a bearer token', async () => {
    const res = await api('GET', '/v1/workspaces');
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHENTICATED');
  });

  it('rejects malformed and unknown tokens', async () => {
    for (const token of ['not-a-token', 'cbk_does-not-exist', '']) {
      const res = await api('GET', '/v1/workspaces', token);
      expect(res.status).toBe(401);
    }
  });

  it('rejects expired credentials', async () => {
    const actor = await seedActor({ role: 'OWNER', expiresAt: '2020-01-01T00:00:00Z' });
    const res = await api('GET', '/v1/workspaces', actor.token);
    expect(res.status).toBe(401);
  });

  it('rejects revoked credentials', async () => {
    const actor = await seedActor({ role: 'OWNER', revokedAt: '2020-01-01T00:00:00Z' });
    const res = await api('GET', '/v1/workspaces', actor.token);
    expect(res.status).toBe(401);
  });

  it('accepts a live credential and keeps /health public', async () => {
    expect((await api('GET', '/health')).status).toBe(200);
    expect((await api('GET', '/v1/workspaces', OWNER_TOKEN)).status).toBe(200);
  });

  it('derives identity from the verified token only, never from client input', async () => {
    const foreignWorkspace = await createWorkspace({ orgId: OTHER_ORG_ID, kind: 'GLOBAL', name: 'Foreign Global' });
    const res = await api('GET', '/v1/workspaces', MEMBER_TOKEN, undefined, {
      'x-organization-id': OTHER_ORG_ID,
      'x-actor-id': '00000000-0000-4000-8000-000000000000',
      'x-workspace-id': foreignWorkspace,
    });
    expect(res.status).toBe(200);
    const ids = res.body.map((w: any) => w.workspace_id);
    expect(ids).not.toContain(foreignWorkspace);
  });
});
