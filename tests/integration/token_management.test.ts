import { describe, expect, it } from 'vitest';
import { MEMBER_TOKEN, OWNER_TOKEN, api, seedActor, seedActorToken } from './helpers.js';

describe('token management: issuance, rotation and revocation (charter item 4)', () => {
  it('issues a working token for the calling actor, inheriting scopes', async () => {
    const actor = await seedActor({ role: 'OWNER' });
    const issued = await api('POST', '/v1/tokens', actor.token, { ttlDays: 1 });
    expect(issued.status).toBe(201);
    expect(issued.body.token).toMatch(/^cbk_/);
    expect(issued.body.tokenPrefix).toBe(issued.body.token.slice(0, 12));

    const works = await api('GET', '/v1/workspaces', issued.body.token);
    expect(works.status).toBe(200);
    // Same actor and organization as the caller.
    const me = await api('GET', '/v1/tokens', issued.body.token);
    expect(me.status).toBe(200);
    expect(me.body.map((t: any) => t.token_id)).toContain(issued.body.tokenId);
  });

  it('supports rotation: issue the replacement, then revoke the old token', async () => {
    const actor = await seedActor({ role: 'OWNER' });
    const rotated = await api('POST', '/v1/tokens', actor.token, {});
    expect(rotated.status).toBe(201);

    const oldTokenId = (await api('GET', '/v1/tokens', actor.token)).body
      .find((t: any) => t.token_prefix === actor.token.slice(0, 12)).token_id;
    expect((await api('DELETE', `/v1/tokens/${oldTokenId}`, rotated.body.token)).status).toBe(200);

    expect((await api('GET', '/v1/workspaces', actor.token)).status).toBe(401);
    expect((await api('GET', '/v1/workspaces', rotated.body.token)).status).toBe(200);
  });

  it('revocation takes effect immediately for the next request', async () => {
    const actor = await seedActor({ role: 'OWNER' });
    const issued = await api('POST', '/v1/tokens', actor.token, {});
    expect((await api('GET', '/v1/workspaces', issued.body.token)).status).toBe(200);
    expect((await api('DELETE', `/v1/tokens/${issued.body.tokenId}`, actor.token)).status).toBe(200);
    expect((await api('GET', '/v1/workspaces', issued.body.token)).status).toBe(401);
    // Revoking twice is a not-found, not a silent success.
    expect((await api('DELETE', `/v1/tokens/${issued.body.tokenId}`, actor.token)).status).toBe(404);
  });

  it('cannot revoke another actor\'s token', async () => {
    const issued = await api('POST', '/v1/tokens', OWNER_TOKEN, {});
    expect(issued.status).toBe(201);
    const res = await api('DELETE', `/v1/tokens/${issued.body.tokenId}`, MEMBER_TOKEN);
    expect(res.status).toBe(404);
    // The owner's token is untouched.
    expect((await api('GET', '/v1/workspaces', issued.body.token)).status).toBe(200);
    expect((await api('DELETE', `/v1/tokens/${issued.body.tokenId}`, OWNER_TOKEN)).status).toBe(200);
  });

  it('does not let non-human actors mint API tokens', async () => {
    const agentToken = await seedActorToken('AGENT');
    const res = await api('POST', '/v1/tokens', agentToken, {});
    expect(res.status).toBe(403);
  });

  it('validates the requested lifetime', async () => {
    expect((await api('POST', '/v1/tokens', OWNER_TOKEN, { ttlDays: 0 })).status).toBe(422);
    expect((await api('POST', '/v1/tokens', OWNER_TOKEN, { ttlDays: 100000 })).status).toBe(422);
  });
});
