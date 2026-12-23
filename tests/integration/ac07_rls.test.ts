import { describe, expect, it } from 'vitest';
import {
  GLOBAL_WS, MEMBER_TOKEN, OTHER_ORG_ID, OTHER_TOKEN, OWNER_TOKEN, PERSONAL_WS, REVIEWER_TOKEN,
  addWorkspaceMember, api, asRuntime, contextFor, createApprovedItem, createProposal,
  createWorkspace, unique,
} from './helpers.js';

describe('AC-7 tenant, workspace and personal isolation', () => {
  it('hides another organization\'s knowledge from reads and search', async () => {
    const title = unique('CrossOrg');
    const item = await createApprovedItem(OWNER_TOKEN, { title, content: title });

    const detail = await api('GET', `/v1/knowledge/${item.knowledgeId}`, OTHER_TOKEN);
    expect(detail.status).toBe(404);
    const search = await api('GET', `/v1/knowledge?query=${encodeURIComponent(title)}`, OTHER_TOKEN);
    expect(search.status).toBe(200);
    expect(search.body.results).toEqual([]);
    const queue = await api('GET', '/v1/review-tasks', OTHER_TOKEN);
    expect(queue.status).toBe(200);
    expect(queue.body).toEqual([]);
  });

  it('hides personal-scope knowledge from everyone but its owner', async () => {
    const proposal = await createProposal(MEMBER_TOKEN, {
      workspaceId: PERSONAL_WS,
      type: 'NOTE',
      title: unique('Personal'),
    });
    expect(proposal.status).toBe(202);

    expect((await api('GET', `/v1/knowledge/${proposal.body.knowledgeId}`, MEMBER_TOKEN)).status).toBe(200);
    expect((await api('GET', `/v1/knowledge/${proposal.body.knowledgeId}`, REVIEWER_TOKEN)).status).toBe(404);
    expect((await api('GET', `/v1/knowledge/${proposal.body.knowledgeId}`, OWNER_TOKEN)).status).toBe(404);
  });

  it('hides drafts and quarantined material from readers without review permission', async () => {
    const proposal = await createProposal(OWNER_TOKEN, { type: 'NOTE' });
    expect((await api('GET', `/v1/knowledge/${proposal.body.knowledgeId}`, MEMBER_TOKEN)).status).toBe(404);
    expect((await api('GET', `/v1/knowledge/${proposal.body.knowledgeId}`, REVIEWER_TOKEN)).status).toBe(200);
  });

  it('hides a workspace-scoped item from non-members of that workspace', async () => {
    const workspaceId = await createWorkspace({ kind: 'PROJECT', name: unique('Private project') });
    await addWorkspaceMember(workspaceId, await userId(OWNER_TOKEN), 'WORKSPACE_ADMIN');
    await addWorkspaceMember(workspaceId, await userId(REVIEWER_TOKEN), 'REVIEWER');

    const title = unique('WorkspaceOnly');
    const proposal = await createProposal(OWNER_TOKEN, { workspaceId, title, content: title });
    expect(proposal.status).toBe(202);
    const task = (await api('GET', '/v1/review-tasks', REVIEWER_TOKEN)).body
      .find((t: any) => t.target_id === proposal.body.knowledgeId);
    const approval = await api('POST', `/v1/review-tasks/${task.review_task_id}/approve`, REVIEWER_TOKEN, {
      expectedCurrentRevisionId: null,
    });
    expect(approval.status).toBe(200);

    expect((await api('GET', `/v1/knowledge/${proposal.body.knowledgeId}`, MEMBER_TOKEN)).status).toBe(404);
    const search = await api('GET', `/v1/knowledge?query=${encodeURIComponent(title)}`, MEMBER_TOKEN);
    expect(search.body.results).toEqual([]);
    const wsList = await api('GET', '/v1/workspaces', MEMBER_TOKEN);
    expect(wsList.body.map((w: any) => w.workspace_id)).not.toContain(workspaceId);
  });

  it('enforces isolation in SQL for a foreign organization context', async () => {
    const other = await contextFor(OTHER_TOKEN);
    await asRuntime(other, async (client) => {
      for (const table of ['knowledge_items', 'knowledge_revisions', 'sources', 'entities', 'review_tasks', 'audit_events']) {
        const res = await client.query(`SELECT count(*)::int AS n FROM ${table}`);
        expect(res.rows[0].n, table).toBe(0);
      }
    });
  });

  it('does not leak another organization through the workspace list', async () => {
    const foreign = await createWorkspace({ orgId: OTHER_ORG_ID, kind: 'GLOBAL', name: 'Foreign Global 2' });
    const own = await api('GET', '/v1/workspaces', OWNER_TOKEN);
    expect(own.body.map((w: any) => w.workspace_id)).not.toContain(foreign);
  });
});

async function userId(token: string): Promise<string> {
  return (await contextFor(token)).actorId;
}
