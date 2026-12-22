import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  GLOBAL_WS, MEMBER_TOKEN, OWNER_TOKEN, PERSONAL_WS, REVIEWER_TOKEN,
  admin, api, createApprovedItem, createProposal, findTaskFor,
} from './helpers.js';

const form = (payload: Record<string, string>) => new URLSearchParams(payload).toString();
const FORM = { 'content-type': 'application/x-www-form-urlencoded' };

interface Session { cookie: string; csrf: string }

async function login(token: string): Promise<Session> {
  const res = await api('POST', '/ui/login', undefined, form({ token }), FORM);
  expect(res.status).toBe(303);
  const setCookies = ([] as string[]).concat(res.headers['set-cookie'] ?? []).join('\n');
  const session = /cb_session=([^;]+)/.exec(setCookies)![1]!;
  const csrf = /cb_csrf=([^;]+)/.exec(setCookies)![1]!;
  return { cookie: `cb_session=${session}; cb_csrf=${csrf}`, csrf };
}

describe('reviewer web UI (Phase 10 MVP)', () => {
  it('redirects unauthenticated requests to the login page', async () => {
    const res = await api('GET', '/ui');
    expect(res.status).toBe(303);
    expect(res.headers.location).toBe('/ui/login');
    expect((await api('GET', '/ui/login')).status).toBe(200);
  });

  it('rejects an invalid token at login', async () => {
    const res = await api('POST', '/ui/login', undefined, form({ token: 'cbk_invalid' }), FORM);
    expect(res.status).toBe(401);
  });

  it('logs in and shows the overview', async () => {
    const session = await login(OWNER_TOKEN);
    const res = await api('GET', '/ui', undefined, undefined, { cookie: session.cookie });
    expect(res.status).toBe(200);
    expect(res.body).toContain('Overview');
    expect(res.body).toContain('Review queue');
  });

  it('lists the review queue and shows the exact hash and content', async () => {
    const proposal = await createProposal(OWNER_TOKEN, { type: 'NOTE' });
    const task = await findTaskFor(proposal.body.knowledgeId);
    const session = await login(REVIEWER_TOKEN);

    const queue = await api('GET', '/ui/review', undefined, undefined, { cookie: session.cookie });
    expect(queue.status).toBe(200);
    expect(queue.body).toContain(`/ui/review/${task.review_task_id}`);

    const bundle = await api('GET', `/ui/review/${task.review_task_id}`, undefined, undefined, { cookie: session.cookie });
    expect(bundle.status).toBe(200);
    expect(bundle.body).toContain(proposal.body.contentHash);
    expect(bundle.body).toContain(task.title);
  });

  it('requires a CSRF token for decisions', async () => {
    const proposal = await createProposal(OWNER_TOKEN, { type: 'NOTE' });
    const task = await findTaskFor(proposal.body.knowledgeId);
    const session = await login(REVIEWER_TOKEN);
    const res = await api('POST', `/ui/review/${task.review_task_id}/approve`, undefined,
      form({ expectedCurrentRevisionId: '' }), { ...FORM, cookie: session.cookie });
    expect(res.status).toBe(403);
    expect(res.body).toContain('FORBIDDEN');
  });

  it('approves a review through the form and reports stale revisions', async () => {
    const proposal = await createProposal(OWNER_TOKEN, { type: 'NOTE' });
    const task = await findTaskFor(proposal.body.knowledgeId);
    const session = await login(REVIEWER_TOKEN);

    const stale = await api('POST', `/ui/review/${task.review_task_id}/approve`, undefined,
      form({ csrf: session.csrf, expectedCurrentRevisionId: randomUUID() }), { ...FORM, cookie: session.cookie });
    expect(stale.status).toBe(409);
    expect(stale.body).toContain('STALE_REVISION');

    const ok = await api('POST', `/ui/review/${task.review_task_id}/approve`, undefined,
      form({ csrf: session.csrf, expectedCurrentRevisionId: '' }), { ...FORM, cookie: session.cookie });
    expect(ok.status).toBe(303);
    const item = await admin.query('SELECT status FROM knowledge_items WHERE knowledge_id=$1', [proposal.body.knowledgeId]);
    expect(item.rows[0].status).toBe('APPROVED');
  });

  it('rejects a review with a rationale', async () => {
    const proposal = await createProposal(OWNER_TOKEN, { type: 'NOTE' });
    const task = await findTaskFor(proposal.body.knowledgeId);
    expect(task.target_id).toBe(proposal.body.knowledgeId);
    const session = await login(REVIEWER_TOKEN);
    const res = await api('POST', `/ui/review/${task.review_task_id}/reject`, undefined,
      form({ csrf: session.csrf, rationale: 'not enough evidence' }), { ...FORM, cookie: session.cookie });
    expect(res.status).toBe(303);
    const item = await admin.query('SELECT status FROM knowledge_items WHERE knowledge_id=$1', [proposal.body.knowledgeId]);
    expect(item.rows[0].status).toBe('REJECTED');
  });

  it('renders untrusted knowledge as inert text (no XSS)', async () => {
    const marker = `xss${randomUUID().slice(0, 8)}`;
    const payload = `<script>alert('${marker}')</script>`;
    await createApprovedItem(OWNER_TOKEN, { type: 'NOTE', title: payload, content: `${marker} ${payload}` });
    const session = await login(OWNER_TOKEN);
    const res = await api('GET', `/ui/search?q=${marker}`, undefined, undefined, { cookie: session.cookie });
    expect(res.status).toBe(200);
    expect(res.body).toContain('&lt;script&gt;');
    expect(res.body).not.toContain(`<script>alert('${marker}')</script>`);
  });

  it('marks personal-scope knowledge as private', async () => {
    const proposal = await createProposal(MEMBER_TOKEN, { workspaceId: PERSONAL_WS, type: 'NOTE' });
    const session = await login(MEMBER_TOKEN);
    const res = await api('GET', `/ui/knowledge/${proposal.body.knowledgeId}`, undefined, undefined, { cookie: session.cookie });
    expect(res.status).toBe(200);
    expect(res.body).toContain('PRIVATE');
  });
});
