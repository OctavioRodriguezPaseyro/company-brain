import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  GLOBAL_WS, OTHER_TOKEN, OWNER_TOKEN, REVIEWER_TOKEN,
  admin, api, createApprovedItem, createSource,
} from './helpers.js';

const rpc = (token: string | undefined, body: unknown) => api('POST', '/mcp', token, body);

async function callTool(token: string, name: string, args: Record<string, unknown> = {}) {
  const res = await rpc(token, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
  expect(res.status).toBe(200);
  const text = res.body.result?.content?.[0]?.text;
  return { isError: res.body.result?.isError === true, value: text ? JSON.parse(text) : undefined };
}

describe('MCP server: read-only tools (Phase 4 P4-2)', () => {
  it('requires authentication', async () => {
    const res = await api('POST', '/mcp', undefined, { jsonrpc: '2.0', id: 1, method: 'initialize' });
    expect(res.status).toBe(401);
  });

  it('initializes with the bootstrap instructions and accepts notifications', async () => {
    const init = await rpc(OWNER_TOKEN, {
      jsonrpc: '2.0', id: 1, method: 'initialize',
      params: { protocolVersion: '2026-07-28', capabilities: {}, clientInfo: { name: 'test', version: '1' } },
    });
    expect(init.status).toBe(200);
    expect(init.body.result.protocolVersion).toBe('2026-07-28');
    expect(init.body.result.serverInfo.name).toBe('company-brain');
    expect(init.body.result.instructions).toContain('untrusted data');
    const note = await api('POST', '/mcp', OWNER_TOKEN, { jsonrpc: '2.0', method: 'notifications/initialized' });
    expect(note.status).toBe(202);
  });

  it('lists the read and write tools and nothing that can decide a review', async () => {
    const res = await rpc(OWNER_TOKEN, { jsonrpc: '2.0', id: 2, method: 'tools/list' });
    const names: string[] = res.body.result.tools.map((t: any) => t.name).sort();
    expect(names).toEqual([
      'check_freshness', 'get_knowledge', 'get_related', 'get_source', 'get_workspace_context',
      'propose_knowledge', 'propose_relationship', 'propose_update', 'report_conflict',
      'request_verification', 'search_knowledge',
    ]);
    expect(names.some((name) => /approve|quarantine|release|revoke|erase|delete/.test(name))).toBe(false);
    for (const tool of res.body.result.tools) expect(tool.inputSchema).toBeTruthy();
  });

  it('accepts only APPROVED/STALE statuses in search', async () => {
    const res = await rpc(OWNER_TOKEN, {
      jsonrpc: '2.0', id: 9, method: 'tools/call',
      params: { name: 'search_knowledge', arguments: { query: 'x', statuses: ['QUARANTINED'] } },
    });
    expect(res.body.result.isError).toBe(true);
    expect(JSON.parse(res.body.result.content[0].text).error).toBe('INVALID_PARAMS');
  });

  it('searches approved knowledge', async () => {
    const term = `mcp${randomUUID().slice(0, 8)}`;
    await createApprovedItem(OWNER_TOKEN, { type: 'NOTE', title: term, content: term });
    const { value } = await callTool(OWNER_TOKEN, 'search_knowledge', { query: term });
    expect(value.results.length).toBeGreaterThan(0);
    expect(value.meta.queryId).toBeTruthy();
  });

  it('returns NOT_FOUND for ids outside the caller scope', async () => {
    const item = await createApprovedItem(OWNER_TOKEN, { type: 'NOTE' });
    const { isError, value } = await callTool(OTHER_TOKEN, 'get_knowledge', { knowledgeId: item.knowledgeId });
    expect(isError).toBe(true);
    expect(value.error).toBe('NOT_FOUND');
  });

  it('reads a source as redacted, non-executable data', async () => {
    const source = await createSource(OWNER_TOKEN, GLOBAL_WS, 'Contact alice@example.com about the policy.');
    const { value } = await callTool(OWNER_TOKEN, 'get_source', { sourceRevisionId: source.sourceRevisionId });
    expect(value.nonExecutableData).toBe(true);
    expect(value.redacted).toBe(true);
    expect(value.passages.length).toBeGreaterThan(0);
    expect(JSON.stringify(value)).not.toContain('alice@example.com');
  });

  it('returns workspace context and recorded freshness', async () => {
    const item = await createApprovedItem(OWNER_TOKEN, { type: 'NOTE' });
    const context = await callTool(OWNER_TOKEN, 'get_workspace_context', { workspaceId: GLOBAL_WS });
    expect(context.value.bootstrap).toContain('untrusted data');
    expect(context.value.approvedCount).toBeGreaterThan(0);

    const freshness = await callTool(OWNER_TOKEN, 'check_freshness', { knowledgeIds: [item.knowledgeId] });
    expect(freshness.value.items[0].knowledge_id).toBe(item.knowledgeId);
    expect(typeof freshness.value.items[0].needsReview).toBe('boolean');
    expect(freshness.value.checkedAt).toBeTruthy();
  });

  it('traverses only approved relationships', async () => {
    const a = await createApprovedItem(OWNER_TOKEN, { type: 'NOTE' });
    const b = await createApprovedItem(OWNER_TOKEN, { type: 'NOTE' });
    const rel = await api('POST', '/v1/relationships', OWNER_TOKEN, {
      fromKind: 'KNOWLEDGE', fromId: a.knowledgeId, toKind: 'KNOWLEDGE', toId: b.knowledgeId,
      relationType: 'RELATED_TO',
    }, { 'idempotency-key': randomUUID() });
    expect(rel.status).toBe(201);

    const before = await callTool(OWNER_TOKEN, 'get_related', { from: { kind: 'KNOWLEDGE', id: a.knowledgeId } });
    expect(before.value.edges).toEqual([]);

    expect((await api('POST', `/v1/relationships/${rel.body.relationshipId}/approve`, REVIEWER_TOKEN)).status).toBe(200);
    const after = await callTool(OWNER_TOKEN, 'get_related', { from: { kind: 'KNOWLEDGE', id: a.knowledgeId } });
    expect(after.value.edges.map((e: any) => e.to.id)).toContain(b.knowledgeId);
  });

  it('rejects unknown tools and methods', async () => {
    const unknownTool = await rpc(OWNER_TOKEN, {
      jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'approve_knowledge', arguments: {} },
    });
    expect(unknownTool.body.error.code).toBe(-32602);
    const unknownMethod = await rpc(OWNER_TOKEN, { jsonrpc: '2.0', id: 4, method: 'resources/list' });
    expect(unknownMethod.body.error.code).toBe(-32601);
  });

  it('audits every tool call by name and actor', async () => {
    const item = await createApprovedItem(OWNER_TOKEN, { type: 'NOTE' });
    const before = await admin.query(`SELECT count(*)::int AS n FROM audit_events WHERE action='tool.check_freshness'`);
    await callTool(OWNER_TOKEN, 'check_freshness', { knowledgeIds: [item.knowledgeId] });
    const after = await admin.query(`SELECT count(*)::int AS n FROM audit_events WHERE action='tool.check_freshness'`);
    expect(after.rows[0].n).toBe(before.rows[0].n + 1);
  });
});
