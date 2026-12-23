import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { GLOBAL_WS, ORG_ID, OWNER_TOKEN, admin, api, createApprovedItem } from './helpers.js';

async function callTool(token: string, name: string, args: Record<string, unknown> = {}) {
  const res = await api('POST', '/mcp', token, {
    jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args },
  });
  expect(res.status).toBe(200);
  const text = res.body.result?.content?.[0]?.text;
  return { isError: res.body.result?.isError === true, value: text ? JSON.parse(text) : undefined };
}

async function newAgent(
  overrides: Record<string, unknown> = {},
  permissions = ['read', 'search', 'propose', 'create'],
): Promise<{ agentId: string; token: string }> {
  const res = await api('POST', '/v1/agents', OWNER_TOKEN, {
    name: `mcp ${randomUUID().slice(0, 8)}`, workspaceId: GLOBAL_WS, permissions, ...overrides,
  });
  expect(res.status).toBe(201);
  const credential = await api('POST', `/v1/agents/${res.body.agentId}/credentials`, OWNER_TOKEN, {});
  expect(credential.status).toBe(201);
  return { agentId: res.body.agentId, token: credential.body.token };
}

describe('MCP write tools (Phase 4 P4-4)', () => {
  it('propose_knowledge creates a pending proposal and replays idempotently', async () => {
    const agent = await newAgent();
    const args = {
      idempotencyKey: randomUUID(), workspaceId: GLOBAL_WS, type: 'NOTE',
      title: `MCP proposal ${randomUUID().slice(0, 8)}`, content: 'content from an agent',
    };
    const first = await callTool(agent.token, 'propose_knowledge', args);
    expect(first.isError).toBe(false);
    expect(first.value.status).toBe('PENDING_REVIEW');
    const second = await callTool(agent.token, 'propose_knowledge', args);
    expect(second.value.knowledgeId).toBe(first.value.knowledgeId);
  });

  it('propose_update creates a corrective revision with CAS', async () => {
    const agent = await newAgent();
    const item = await createApprovedItem(OWNER_TOKEN, { type: 'NOTE' });
    const current = await admin.query('SELECT current_revision_id FROM knowledge_items WHERE knowledge_id=$1', [item.knowledgeId]);

    const stale = await callTool(agent.token, 'propose_update', {
      idempotencyKey: randomUUID(), knowledgeId: item.knowledgeId,
      expectedCurrentRevisionId: randomUUID(), content: 'stale edit', reason: 'test',
    });
    expect(stale.isError).toBe(true);
    expect(stale.value.error).toBe('STALE_REVISION');

    const ok = await callTool(agent.token, 'propose_update', {
      idempotencyKey: randomUUID(), knowledgeId: item.knowledgeId,
      expectedCurrentRevisionId: current.rows[0].current_revision_id, content: 'corrected content', reason: 'fix typo',
    });
    expect(ok.isError).toBe(false);
    expect(ok.value.previousRevisionId).toBe(item.revisionId);
    const revisions = await admin.query('SELECT count(*)::int AS n FROM knowledge_revisions WHERE knowledge_id=$1', [item.knowledgeId]);
    expect(revisions.rows[0].n).toBe(2);
  });

  it('propose_relationship creates a PROPOSED relationship', async () => {
    const agent = await newAgent();
    const a = await createApprovedItem(OWNER_TOKEN, { type: 'NOTE' });
    const b = await createApprovedItem(OWNER_TOKEN, { type: 'NOTE' });
    const res = await callTool(agent.token, 'propose_relationship', {
      idempotencyKey: randomUUID(),
      from: { kind: 'KNOWLEDGE', id: a.knowledgeId },
      to: { kind: 'KNOWLEDGE', id: b.knowledgeId },
      relationType: 'RELATED_TO',
    });
    expect(res.isError).toBe(false);
    expect(res.value.status).toBe('PROPOSED');
  });

  it('returns CONFLICT (not a crash) when an agent replays a job idempotency key', async () => {
    const agent = await newAgent();
    const item = await createApprovedItem(OWNER_TOKEN, { type: 'NOTE' });
    const args = { idempotencyKey: randomUUID(), knowledgeIds: [item.knowledgeId], reason: 'replay' };
    const first = await callTool(agent.token, 'request_verification', args);
    expect(first.isError).toBe(false);
    const second = await callTool(agent.token, 'request_verification', args);
    expect(second.isError).toBe(true);
    expect(second.value.error).toBe('CONFLICT');
  });

  it('report_conflict deduplicates by payload', async () => {
    const agent = await newAgent();
    const args = { kind: 'CONTRADICTION', description: `conflict ${randomUUID()}` };
    const first = await callTool(agent.token, 'report_conflict', args);
    const second = await callTool(agent.token, 'report_conflict', args);
    expect(first.isError).toBe(false);
    expect(first.value.existing).toBe(false);
    expect(second.value).toMatchObject({ existing: true, conflictId: first.value.conflictId });
  });
});

describe('agent limits, circuits and kill switches (Phase 4 P4-3)', () => {
  it('enforces the per-minute request limit', async () => {
    const agent = await newAgent({ requestLimitPerMin: 3 });
    for (let i = 0; i < 3; i++) {
      expect((await callTool(agent.token, 'check_freshness', { knowledgeIds: [randomUUID()] })).isError).toBe(false);
    }
    const limited = await callTool(agent.token, 'check_freshness', { knowledgeIds: [randomUUID()] });
    expect(limited.isError).toBe(true);
    expect(limited.value.error).toBe('RATE_LIMITED');
  });

  it('opens the circuit after five identical calls and audits it', async () => {
    const agent = await newAgent();
    const args = { knowledgeIds: [randomUUID()] };
    for (let i = 0; i < 5; i++) {
      expect((await callTool(agent.token, 'check_freshness', args)).isError).toBe(false);
    }
    const tripped = await callTool(agent.token, 'check_freshness', args);
    expect(tripped.isError).toBe(true);
    expect(tripped.value.error).toBe('RATE_LIMITED');
    const audit = await admin.query(
      `SELECT count(*)::int AS n FROM audit_events WHERE action='agent.circuit_open' AND actor_id=$1`,
      [(await admin.query('SELECT agent_id FROM agents WHERE agent_id=$1', [agent.agentId])).rows[0].agent_id],
    );
    expect(audit.rows[0].n).toBe(1);
  });

  it('enforces the daily token budget', async () => {
    const agent = await newAgent({ tokenLimitPerDay: 1 });
    const res = await callTool(agent.token, 'check_freshness', { knowledgeIds: [randomUUID()] });
    expect(res.isError).toBe(true);
    expect(res.value.error).toBe('QUOTA_EXCEEDED');
  });

  it('honors the organization kill switch before any tool work', async () => {
    const agent = await newAgent();
    await admin.query(`UPDATE organizations SET settings = settings || '{"killSwitch":{"enabled":true}}'::jsonb WHERE organization_id=$1`, [ORG_ID]);
    try {
      const res = await callTool(agent.token, 'check_freshness', { knowledgeIds: [randomUUID()] });
      expect(res.isError).toBe(true);
      expect(res.value.error).toBe('ORG_KILL_SWITCH');
    } finally {
      await admin.query(`UPDATE organizations SET settings = settings #- '{killSwitch}' WHERE organization_id=$1`, [ORG_ID]);
    }
  });

  it('rejects a suspended agent at authentication', async () => {
    const agent = await newAgent();
    await admin.query(`UPDATE agents SET status='SUSPENDED' WHERE agent_id=$1`, [agent.agentId]);
    const res = await api('POST', '/mcp', agent.token, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
    expect(res.status).toBe(401);
  });
});
