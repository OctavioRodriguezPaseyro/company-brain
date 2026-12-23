import { describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import {
  GLOBAL_WS, MEMBER_TOKEN, ORG_ID, OTHER_ORG_ID, OTHER_TOKEN, OWNER_TOKEN, PERSONAL_WS, PROJECT_WS, REVIEWER_TOKEN,
  addWorkspaceMember, admin, api, asRuntime, contextFor, createApprovedItem, createEntity, createProposal,
  createSource, createWorkspace, env, unique,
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

  it('confines SERVICE to a personal workspace only through the job workspace scope', async () => {
    const personalSource = await createSource(MEMBER_TOKEN, PERSONAL_WS);
    const personalEntity = await createEntity(MEMBER_TOKEN, PERSONAL_WS);
    const service = {
      ...(await contextFor(MEMBER_TOKEN)),
      actorType: 'SERVICE',
      actorId: '00000000-0000-4000-8000-0000000000a1',
      workspaceId: null,
    };
    const visible = async (workspaceId?: string) => asRuntime({ ...service, workspaceId }, async (client) => ({
      sources: (await client.query('SELECT count(*)::int AS n FROM sources WHERE source_id=$1', [personalSource.sourceId])).rows[0].n,
      entities: (await client.query('SELECT count(*)::int AS n FROM entities WHERE entity_id=$1', [personalEntity.entityId])).rows[0].n,
    }));

    expect(await visible()).toEqual({ sources: 0, entities: 0 });
    expect(await visible(PERSONAL_WS)).toEqual({ sources: 1, entities: 1 });
  });

  it('denies runtime deletes and membership escalation', async () => {
    const item = await createApprovedItem(OWNER_TOKEN, { type: 'NOTE' });
    const member = await contextFor(MEMBER_TOKEN);
    await asRuntime(member, async (client) => {
      // The row is readable, but DELETE is denied by the restrictive policy.
      const deleted = await client.query('DELETE FROM knowledge_items WHERE knowledge_id=$1', [item.knowledgeId]);
      expect(deleted.rowCount).toBe(0);
      // No self-escalation to organization OWNER or workspace admin.
      const org = await client.query(`UPDATE organization_members SET role='OWNER' WHERE user_id=$1`, [member.actorId]);
      expect(org.rowCount).toBe(0);
      const ws = await client.query(`UPDATE workspace_members SET role='WORKSPACE_ADMIN' WHERE user_id=$1`, [member.actorId]);
      expect(ws.rowCount).toBe(0);
    });
    const stillThere = await admin.query('SELECT 1 FROM knowledge_items WHERE knowledge_id=$1', [item.knowledgeId]);
    expect(stillThere.rowCount).toBe(1);
    expect((await admin.query('SELECT role FROM organization_members WHERE user_id=$1', [member.actorId])).rows[0].role).toBe('MEMBER');
    expect((await admin.query('SELECT role FROM workspace_members WHERE user_id=$1 AND workspace_id=$2', [member.actorId, PROJECT_WS])).rows[0].role).toBe('CONTRIBUTOR');
  });

  it('rejects tokens from another organization when the deployment pins one', async () => {
    const pinned = buildApp(env.DATABASE_URL!, { organizationId: ORG_ID });
    try {
      const foreign = await pinned.inject({
        method: 'GET', url: '/v1/workspaces', headers: { authorization: `Bearer ${OTHER_TOKEN}` },
      });
      expect(foreign.statusCode).toBe(401);
      const own = await pinned.inject({
        method: 'GET', url: '/v1/workspaces', headers: { authorization: `Bearer ${OWNER_TOKEN}` },
      });
      expect(own.statusCode).toBe(200);
    } finally {
      await pinned.close();
    }
  });

  it('scopes source revisions and entity aliases to their readable parent', async () => {
    const personalSource = await createSource(MEMBER_TOKEN, PERSONAL_WS);
    const personalEntity = await createEntity(MEMBER_TOKEN, PERSONAL_WS);
    const counts = async (context: any) => asRuntime(context, async (client) => ({
      revisions: (await client.query('SELECT count(*)::int AS n FROM source_revisions WHERE source_id=$1', [personalSource.sourceId])).rows[0].n,
      aliases: (await client.query('SELECT count(*)::int AS n FROM entity_aliases WHERE entity_id=$1', [personalEntity.entityId])).rows[0].n,
    }));

    const reviewer = await contextFor(REVIEWER_TOKEN);
    expect(await counts(reviewer)).toEqual({ revisions: 0, aliases: 0 });
    expect(await counts(await contextFor(MEMBER_TOKEN))).toEqual({ revisions: 1, aliases: 1 });

    const service = { ...reviewer, actorType: 'SERVICE', actorId: '00000000-0000-4000-8000-0000000000a1', workspaceId: null };
    expect(await counts(service)).toEqual({ revisions: 0, aliases: 0 });
  });
});

async function userId(token: string): Promise<string> {
  return (await contextFor(token)).actorId;
}
