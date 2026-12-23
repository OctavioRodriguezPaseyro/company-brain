import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { GLOBAL_WS, MEMBER_TOKEN, OWNER_TOKEN, admin, api, createProposal, findTaskFor } from './helpers.js';

async function registerAgent(permissions = ['read', 'search'], workspaceId = GLOBAL_WS): Promise<string> {
  const res = await api('POST', '/v1/agents', OWNER_TOKEN, {
    name: `Agent ${randomUUID().slice(0, 8)}`, workspaceId, permissions,
  });
  expect(res.status).toBe(201);
  return res.body.agentId;
}

async function issue(agentId: string) {
  const res = await api('POST', `/v1/agents/${agentId}/credentials`, OWNER_TOKEN, { ttlDays: 1 });
  expect(res.status).toBe(201);
  return res.body as { credentialId: string; token: string; tokenPrefix: string; scopes: string[] };
}

describe('agents: registry and credential lifecycle (Phase 4 P4-1)', () => {
  it('registers an agent with a grant and reports effective access', async () => {
    const agentId = await registerAgent();
    const list = await api('GET', '/v1/agents', OWNER_TOKEN);
    expect(list.body.map((a: any) => a.agent_id)).toContain(agentId);
    const access = await api('GET', `/v1/agents/${agentId}/effective-access`, OWNER_TOKEN);
    expect(access.status).toBe(200);
    expect(access.body.permissions).toEqual(expect.arrayContaining(['read', 'search']));
  });

  it('rejects forbidden permissions without creating a row', async () => {
    const before = await admin.query('SELECT count(*)::int AS n FROM agents');
    const res = await api('POST', '/v1/agents', OWNER_TOKEN, { name: 'evil', permissions: ['read', 'approve'] });
    expect(res.status).toBe(422);
    expect(res.body.error.details.fieldErrors[0].code).toBe('forbidden_scope:approve');
    const after = await admin.query('SELECT count(*)::int AS n FROM agents');
    expect(after.rows[0].n).toBe(before.rows[0].n);
  });

  it('requires an administrator to register agents', async () => {
    const res = await api('POST', '/v1/agents', MEMBER_TOKEN, { name: 'x', permissions: ['read'] });
    expect(res.status).toBe(403);
  });

  it('issues a credential that authenticates as an agent, storing only its hash', async () => {
    const agentId = await registerAgent();
    const issued = await issue(agentId);
    expect(issued.token).toMatch(/^cbk_/);
    expect(issued.tokenPrefix).toBe(issued.token.slice(0, 12));

    const workspaces = await api('GET', '/v1/workspaces', issued.token);
    expect(workspaces.status).toBe(200);
    expect(workspaces.body.map((w: any) => w.workspace_id)).toContain(GLOBAL_WS);

    const stored = await admin.query('SELECT token_hash FROM agent_credentials WHERE credential_id=$1', [issued.credentialId]);
    expect(stored.rows[0].token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(stored.rows[0].token_hash).not.toContain(issued.token);
    const exposure = await api('GET', `/v1/agents/${agentId}/effective-access`, OWNER_TOKEN);
    expect(JSON.stringify(exposure.body)).not.toContain(issued.token);
  });

  it('never lets an agent approve', async () => {
    const agentId = await registerAgent();
    const issued = await issue(agentId);
    const proposal = await createProposal(OWNER_TOKEN, { type: 'NOTE' });
    const task = await findTaskFor(proposal.body.knowledgeId);
    const res = await api('POST', `/v1/review-tasks/${task.review_task_id}/approve`, issued.token, {
      expectedCurrentRevisionId: null,
    });
    expect(res.status).toBe(403);
  });

  it('rejects revoked, expired and suspended credentials on the next request', async () => {
    const agentId = await registerAgent();
    const issued = await issue(agentId);

    await api('POST', `/v1/agents/${agentId}/credentials/${issued.credentialId}/revoke`, OWNER_TOKEN);
    expect((await api('GET', '/v1/workspaces', issued.token)).status).toBe(401);
    expect((await api('POST', `/v1/agents/${agentId}/credentials/${issued.credentialId}/revoke`, OWNER_TOKEN)).status).toBe(404);

    const second = await issue(agentId);
    await admin.query(`UPDATE agent_credentials SET expires_at = now() - interval '1 hour' WHERE credential_id=$1`, [second.credentialId]);
    expect((await api('GET', '/v1/workspaces', second.token)).status).toBe(401);

    const third = await issue(agentId);
    await admin.query(`UPDATE agents SET status='SUSPENDED' WHERE agent_id=$1`, [agentId]);
    expect((await api('GET', '/v1/workspaces', third.token)).status).toBe(401);
  });

  it('rejects a credential overlap beyond 24 hours', async () => {
    const agentId = await registerAgent();
    await issue(agentId);
    await admin.query(`UPDATE agent_credentials SET created_at = now() - interval '2 days' WHERE agent_id=$1`, [agentId]);
    const res = await api('POST', `/v1/agents/${agentId}/credentials`, OWNER_TOKEN, {});
    expect(res.status).toBe(409);
  });

  it('does not let an agent manage its own credentials', async () => {
    const agentId = await registerAgent();
    const issued = await issue(agentId);
    const selfIssue = await api('POST', `/v1/agents/${agentId}/credentials`, issued.token, {});
    expect(selfIssue.status).toBe(403);
    const selfRevoke = await api('POST', `/v1/agents/${agentId}/credentials/${issued.credentialId}/revoke`, issued.token);
    expect(selfRevoke.status).toBe(403);
  });

  it('hides agents and credentials from other organizations', async () => {
    const agentId = await registerAgent();
    const other = await api('GET', `/v1/agents/${agentId}/effective-access`, (await import('./helpers.js')).OTHER_TOKEN);
    expect(other.status).toBe(404);
    const issueOther = await api('POST', `/v1/agents/${agentId}/credentials`, (await import('./helpers.js')).OTHER_TOKEN, {});
    expect(issueOther.status).toBe(404);
  });
});
