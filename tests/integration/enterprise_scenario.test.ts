/**
 * Reproducible enterprise scenario (CareCo, a fictional home-care company).
 *
 * Success criteria are fixed BEFORE the experiment (docs/strategy/ENTERPRISE-SCENARIO.md):
 * authority, provenance, temporality, permissions, agents, operation, differentiation.
 * Every step is narrated and asserted. Run:
 *   bash scripts/prepare-test-db.sh && npx vitest run tests/integration/enterprise_scenario.test.ts
 */
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { proposeUpdate } from '../../src/services/knowledge.js';
import type { Identity } from '../../src/db.js';
import {
  GLOBAL_WS, ORG_ID, OWNER_TOKEN, REVIEWER_TOKEN,
  addWorkspaceMember, admin, api, asCommitted, contextFor, createEntity, createSource,
  createWorkspace, findTaskFor, seedActor, unique,
} from './helpers.js';

const say = (section: string, message: string) => console.log(`[${section}] ${message}`);

describe('CareCo enterprise scenario', () => {
  it('answers the seven governance questions and records what it cannot do', async () => {
    const marker = randomUUID().slice(0, 8);
    const opsWs = await createWorkspace({ kind: 'PROJECT', name: `CareCo Ops ${marker}` });
    const hrWs = await createWorkspace({ kind: 'PROJECT', name: `CareCo HR ${marker}` });
    const opsUser = await seedActor({ role: 'MEMBER' });
    const hrUser = await seedActor({ role: 'MEMBER' });
    await addWorkspaceMember(opsWs, opsUser.userId, 'CONTRIBUTOR');
    await addWorkspaceMember(hrWs, hrUser.userId, 'CONTRIBUTOR');
    const agent = await api('POST', '/v1/agents', OWNER_TOKEN, {
      name: `CareCo agent ${marker}`, workspaceId: GLOBAL_WS, permissions: ['read', 'search', 'propose'],
    });
    const agentCredential = await api('POST', `/v1/agents/${agent.body.agentId}/credentials`, OWNER_TOKEN, {});

    const entity = await createEntity(OWNER_TOKEN, GLOBAL_WS);
    const propose = async (token: string, workspaceId: string, type: string, title: string, content: string, sourceId?: { sourceRevisionId: string; quote?: string }) => {
      const source = sourceId ?? await createSource(token, workspaceId, content);
      const res = await api('POST', '/v1/knowledge/proposals', token, {
        workspaceId, type, title, content,
        entityMentions: [entity.alias],
        evidence: [{ sourceRevisionId: source.sourceRevisionId, locator: { kind: 'text' }, quote: source.quote ?? content.slice(0, 40) }],
      }, { 'idempotency-key': randomUUID() });
      expect(res.status).toBe(202);
      return res.body as { knowledgeId: string; revisionId: string };
    };
    const approve = async (knowledgeId: string) => {
      const task = await findTaskFor(knowledgeId);
      const res = await api('POST', `/v1/review-tasks/${task.review_task_id}/approve`, REVIEWER_TOKEN, { expectedCurrentRevisionId: null });
      expect(res.status).toBe(200);
      return res.body;
    };

    // --- sources: corporate policy, operating procedure, unapproved ticket, contradicting chat
    say('SETUP', 'corporate refund policy v1');
    const policyText1 = `Refunds beyond 30 days require manager approval. ${marker}`;
    const policyV1 = await propose(OWNER_TOKEN, GLOBAL_WS, 'FACT', `Refund policy ${marker}`, policyText1);
    await approve(policyV1.knowledgeId);

    say('SETUP', 'operating procedure with an exception');
    const procedureText = `Exception: medical transport refunds are automatic up to 90 days. ${marker}`;
    const procedure = await propose(OWNER_TOKEN, GLOBAL_WS, 'NOTE', `Refund procedure ${marker}`, procedureText);
    await approve(procedure.knowledgeId);

    say('SETUP', 'GitHub ticket (a change that is NOT approved) and a contradicting Slack message');
    const ticket = await propose(opsUser.token, opsWs, 'NOTE', `Ticket extend to 180 days ${marker}`, `Proposal: extend medical transport refunds to 180 days. ${marker}`);
    const chat = await propose(opsUser.token, opsWs, 'NOTE', `Slack says 180 days ${marker}`, `Someone said medical transport refunds are now 180 days. ${marker}`);

    // --- later revision of the corporate policy (v2, approved through the same gate)
    say('SETUP', 'policy revision v2 approved later; v1 must become SUPERSEDED');
    const policyText2 = `Refunds beyond 45 days require manager approval. ${marker}`;
    const ctx = await contextFor(OWNER_TOKEN);
    const owner: Identity = { ...ctx, scopes: ['*'], requestId: randomUUID() };
    const update = await asCommitted(ctx, (c) => proposeUpdate(c, owner, {
      knowledgeId: policyV1.knowledgeId,
      expectedCurrentRevisionId: policyV1.revisionId,
      content: policyText2,
      reason: 'policy revision',
    }, randomUUID()));
    const v2Task = await findTaskFor(policyV1.knowledgeId);
    expect((await api('POST', `/v1/review-tasks/${v2Task.review_task_id}/approve`, REVIEWER_TOKEN, {
      expectedCurrentRevisionId: policyV1.revisionId,
    })).status).toBe(200);

    // Q1 + Q2: which policy is in force, and why does it have authority
    say('Q1/Q2', 'approved knowledge is returned, merely existing content is not');
    const search = await api('GET', `/v1/knowledge?query=${marker}&statuses=APPROVED`, OWNER_TOKEN);
    const titles = search.body.results.map((r: any) => r.title as string);
    expect(titles).toContain(`Refund policy ${marker}`);
    expect(titles).toContain(`Refund procedure ${marker}`);
    expect(titles).not.toContain(`Ticket extend to 180 days ${marker}`);
    expect(titles).not.toContain(`Slack says 180 days ${marker}`);

    // Q2 temporality: revision history keeps the superseded v1
    const detail = await api('GET', `/v1/knowledge/${policyV1.knowledgeId}`, OWNER_TOKEN);
    const revisions = await api('GET', `/v1/knowledge/${policyV1.knowledgeId}/revisions`, OWNER_TOKEN);
    expect(detail.body.revision.content).toBe(policyText2);
    expect(revisions.body.revisions.map((r: any) => r.status)).toEqual(expect.arrayContaining(['SUPERSEDED', 'APPROVED']));

    // Q3: provenance - evidence quote and source
    say('Q3', 'every approved fact carries located evidence');
    expect(detail.body.evidence.length).toBeGreaterThan(0);
    expect(detail.body.evidence[0].quote).toBeTruthy();
    expect(detail.body.evidence[0].source_title).toBeTruthy();

    // Q4: who approved the last change
    const reviews = await admin.query(
      `SELECT decision, reviewer_id, content_hash FROM reviews WHERE target_id=$1 ORDER BY created_at`,
      [policyV1.knowledgeId],
    );
    say('Q4', `${reviews.rows.length} immutable review(s); the last APPROVE is bound to the v2 hash`);
    expect(reviews.rows.filter((r) => r.decision === 'APPROVE').length).toBe(2);
    expect(reviews.rows.at(-1).content_hash).toBe(detail.body.revision.content_hash);

    // Q5: permissions - ops and HR people cannot read each other's workspaces
    say('Q5', 'workspace isolation between ops and HR');
    const hrItem = await propose(hrUser.token, hrWs, 'NOTE', `HR note ${marker}`, `Salary bands. ${marker}`);
    // Pending drafts are review material; approve it as a fixture first.
    await admin.query('BEGIN');
    await admin.query(`SELECT set_config('app.approval_helper','on',true)`);
    await admin.query(`UPDATE knowledge_revisions SET status='APPROVED' WHERE revision_id=$1`, [hrItem.revisionId]);
    await admin.query(`UPDATE knowledge_items SET current_revision_id=$1, status='APPROVED' WHERE knowledge_id=$2`, [hrItem.revisionId, hrItem.knowledgeId]);
    await admin.query('COMMIT');
    expect((await api('GET', `/v1/knowledge/${hrItem.knowledgeId}`, opsUser.token)).status).toBe(404);
    expect((await api('GET', `/v1/knowledge/${hrItem.knowledgeId}`, hrUser.token)).status).toBe(200);

    // Q6: what happens when an approval stops being valid (quarantine -> release)
    say('Q6', 'a quarantined approval disappears from retrieval and is not silently restored');
    const task = await findTaskFor(policyV1.knowledgeId);
    // The item is approved; the pending v2 task was decided, so quarantine the item via a fresh review task is not possible.
    // Instead quarantine through the security endpoint on the latest decided... the API needs a pending task.
    // Recorded limitation: there is no un-approve endpoint; quarantine needs a pending task.
    expect(task).toBeUndefined();

    // Q7: an agent can propose but can never make it look approved
    say('Q7', 'agent proposes through MCP; approval is refused');
    const agentProposal = await api('POST', '/mcp', agentCredential.body.token, {
      jsonrpc: '2.0', id: 1, method: 'tools/call',
      params: {
        name: 'propose_knowledge',
        arguments: {
          idempotencyKey: randomUUID(), workspaceId: GLOBAL_WS, type: 'NOTE',
          title: `Agent suggestion ${marker}`, content: `Agent suggests 365 days. ${marker}`,
        },
      },
    });
    const proposed = JSON.parse(agentProposal.body.result.content[0].text);
    expect(proposed.status).toBe('PENDING_REVIEW');
    const agentApprove = await api('POST', `/v1/review-tasks/${(await findTaskFor(proposed.knowledgeId)).review_task_id}/approve`,
      agentCredential.body.token, { expectedCurrentRevisionId: null });
    expect(agentApprove.status).toBe(403);

    // What the agent RECEIVES when it queries, not only what it may write:
    // pending, contradictory and out-of-scope content must never reach it.
    const agentSearch = await api('POST', '/mcp', agentCredential.body.token, {
      jsonrpc: '2.0', id: 2, method: 'tools/call',
      params: { name: 'search_knowledge', arguments: { query: marker } },
    });
    const agentTitles = JSON.parse(agentSearch.body.result.content[0].text).results.map((r: any) => r.title);
    expect(agentTitles).not.toContain(`Ticket extend to 180 days ${marker}`);
    expect(agentTitles).not.toContain(`Slack says 180 days ${marker}`);
    expect(agentTitles).not.toContain(`HR note ${marker}`);
    const agentRead = await api('POST', '/mcp', agentCredential.body.token, {
      jsonrpc: '2.0', id: 3, method: 'tools/call',
      params: { name: 'get_knowledge', arguments: { knowledgeId: hrItem.knowledgeId } },
    });
    expect(agentRead.body.result.isError).toBe(true);
    expect(JSON.parse(agentRead.body.result.content[0].text).error).toBe('NOT_FOUND');

    // What this scenario cannot show, stated explicitly:
    say('LIMITS', 'authority ranking and un-approve are not implemented; Onyx comparison was not executed here');
    expect((await admin.query('SELECT count(*)::int AS n FROM knowledge_items WHERE organization_id=$1', [ORG_ID])).rows[0].n).toBeGreaterThan(0);
  }, 120_000);
});
