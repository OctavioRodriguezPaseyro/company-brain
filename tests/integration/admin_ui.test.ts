import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { GLOBAL_WS, MEMBER_TOKEN, ORG_ID, OWNER_TOKEN, admin, api, createEntity, uiLogin } from './helpers.js';

const form = (payload: Record<string, string>) => new URLSearchParams(payload).toString();
const FORM = { 'content-type': 'application/x-www-form-urlencoded' };

describe('admin screens (Phase 10)', () => {
  it('shows the audit history with a verified hash chain', async () => {
    const session = await uiLogin(OWNER_TOKEN);
    const res = await api('GET', '/ui/audit', undefined, undefined, { cookie: session.cookie });
    expect(res.status).toBe(200);
    expect(res.body).toContain('Audit history');
    expect(res.body).toContain('chain verified');
    expect(res.body).toContain('Event hash');
    expect(res.body).not.toContain('chain broken');
  });

  it('does not report a broken chain to non-audit users', async () => {
    const session = await uiLogin(MEMBER_TOKEN);
    const res = await api('GET', '/ui/audit', undefined, undefined, { cookie: session.cookie });
    expect(res.status).toBe(200);
    expect(res.body).not.toContain('chain broken');
    expect(res.body).toContain('your own events only');
  });

  it('shows job health to administrators', async () => {
    const session = await uiLogin(OWNER_TOKEN);
    const res = await api('GET', '/ui/maintenance', undefined, undefined, { cookie: session.cookie });
    expect(res.status).toBe(200);
    expect(res.body).toContain('Maintenance & health');
    expect(res.body).toContain('Jobs');
    expect(res.body).toMatch(/no expired leases|expired lease/);
  });

  it('hides job details from non-administrators', async () => {
    const session = await uiLogin(MEMBER_TOKEN);
    const res = await api('GET', '/ui/maintenance', undefined, undefined, { cookie: session.cookie });
    expect(res.status).toBe(200);
    expect(res.body).toContain('require an administrator');
  });

  it('lists agents and issues a credential that is shown once', async () => {
    const session = await uiLogin(OWNER_TOKEN);
    const name = `ui agent ${randomUUID().slice(0, 8)}`;
    const agent = await api('POST', '/v1/agents', OWNER_TOKEN, { name, workspaceId: GLOBAL_WS, permissions: ['read'] });
    expect(agent.status).toBe(201);

    const list = await api('GET', '/ui/agents', undefined, undefined, { cookie: session.cookie });
    expect(list.status).toBe(200);
    expect(list.body).toContain(name);

    const issued = await api('POST', `/ui/agents/${agent.body.agentId}/credentials`, undefined,
      form({ csrf: session.csrf }), { ...FORM, cookie: session.cookie });
    expect(issued.status).toBe(201);
    const token = /cbk_[A-Za-z0-9_-]+/.exec(issued.body)?.[0];
    expect(token).toBeTruthy();
    expect((await api('GET', '/v1/workspaces', token!)).status).toBe(200);

    const credentialId = (await admin.query(
      `SELECT credential_id FROM agent_credentials WHERE agent_id=$1 AND revoked_at IS NULL`, [agent.body.agentId],
    )).rows[0].credential_id;
    const revoked = await api('POST', `/ui/agents/${agent.body.agentId}/credentials/${credentialId}/revoke`, undefined,
      form({ csrf: session.csrf }), { ...FORM, cookie: session.cookie });
    expect(revoked.status).toBe(303);
    expect((await api('GET', '/v1/workspaces', token!)).status).toBe(401);
  });

  it('shows usage counters to administrators only', async () => {
    const agent = await api('POST', '/v1/agents', OWNER_TOKEN, {
      name: `usage agent ${randomUUID().slice(0, 8)}`, workspaceId: GLOBAL_WS, permissions: ['read'],
    });
    await admin.query(
      `INSERT INTO usage_counters(organization_id, agent_id, window_start, requests, tokens, cost_usd)
       VALUES ($1,$2,date_trunc('minute', now()), 7, 42, 0.25)`,
      [ORG_ID, agent.body.agentId],
    );
    const ownerSession = await uiLogin(OWNER_TOKEN);
    const owner = await api('GET', '/ui/usage', undefined, undefined, { cookie: ownerSession.cookie });
    expect(owner.status).toBe(200);
    expect(owner.body).toContain('Usage');
    expect(owner.body).toContain('<td>7</td><td>42</td>');

    const memberSession = await uiLogin(MEMBER_TOKEN);
    const member = await api('GET', '/ui/usage', undefined, undefined, { cookie: memberSession.cookie });
    expect(member.status).toBe(200);
    expect(member.body).toContain('require an administrator');
  });

  it('resolves an entity ambiguity without merging entities', async () => {
    const alias = `Ambiguous ${randomUUID().slice(0, 8)}`;
    const first = await createEntity(OWNER_TOKEN, GLOBAL_WS, alias);
    const second = await createEntity(OWNER_TOKEN, GLOBAL_WS, alias);
    expect((await api('POST', '/v1/entities/resolve', OWNER_TOKEN, { alias })).body.resolution).toBe('AMBIGUOUS');
    const aliasHash = (await admin.query(
      `SELECT alias_hash FROM entity_resolution_candidates WHERE raw_alias=$1 LIMIT 1`, [alias],
    )).rows[0].alias_hash;

    const session = await uiLogin(OWNER_TOKEN);
    const page = await api('GET', '/ui/entities', undefined, undefined, { cookie: session.cookie });
    expect(page.status).toBe(200);
    expect(page.body).toContain(alias);

    const resolved = await api('POST', '/ui/entities/resolve', undefined,
      form({ csrf: session.csrf, aliasHash, entityId: first.entityId }), { ...FORM, cookie: session.cookie });
    expect(resolved.status).toBe(303);

    const candidates = await admin.query(
      `SELECT status, resolved_to FROM entity_resolution_candidates WHERE alias_hash=$1`, [aliasHash]);
    for (const candidate of candidates.rows) {
      expect(candidate.status).toBe('RESOLVED');
      expect(candidate.resolved_to).toBe(first.entityId);
    }
    const entities = await admin.query(
      `SELECT status, merged_into_id FROM entities WHERE entity_id = ANY($1::uuid[])`, [[first.entityId, second.entityId]]);
    for (const entity of entities.rows) {
      expect(entity.status).toBe('ACTIVE');
      expect(entity.merged_into_id).toBeNull();
    }
  });

  it('denies ambiguity resolution to non-curators and supports dismissal', async () => {
    const alias = `Ambiguous ${randomUUID().slice(0, 8)}`;
    await createEntity(OWNER_TOKEN, GLOBAL_WS, alias);
    await createEntity(OWNER_TOKEN, GLOBAL_WS, alias);
    await api('POST', '/v1/entities/resolve', OWNER_TOKEN, { alias });
    const aliasHash = (await admin.query(
      `SELECT alias_hash FROM entity_resolution_candidates WHERE raw_alias=$1 LIMIT 1`, [alias],
    )).rows[0].alias_hash;

    const memberSession = await uiLogin(MEMBER_TOKEN);
    const denied = await api('POST', '/ui/entities/resolve', undefined,
      form({ csrf: memberSession.csrf, aliasHash, entityId: '00000000-0000-4000-8000-000000000000' }),
      { ...FORM, cookie: memberSession.cookie });
    // Not even the existence of the ambiguity is revealed to a non-curator.
    expect(denied.status).toBe(404);

    const ownerSession = await uiLogin(OWNER_TOKEN);
    const dismissed = await api('POST', '/ui/entities/dismiss', undefined,
      form({ csrf: ownerSession.csrf, aliasHash }), { ...FORM, cookie: ownerSession.cookie });
    expect(dismissed.status).toBe(303);
    const rows = await admin.query(
      `SELECT status FROM entity_resolution_candidates WHERE alias_hash=$1`, [aliasHash]);
    for (const row of rows.rows) expect(row.status).toBe('DISMISSED');
  });

  it('shows the permission matrix to administrators and denies others', async () => {
    const session = await uiLogin(OWNER_TOKEN);
    const res = await api('GET', '/ui/permissions', undefined, undefined, { cookie: session.cookie });
    expect(res.status).toBe(200);
    expect(res.body).toContain('Organization members');
    expect(res.body).toContain('owner@company.test');

    const memberSession = await uiLogin(MEMBER_TOKEN);
    const denied = await api('GET', '/ui/permissions', undefined, undefined, { cookie: memberSession.cookie });
    expect(denied.status).toBe(403);
    expect(denied.body).toContain('FORBIDDEN');
  });
});
