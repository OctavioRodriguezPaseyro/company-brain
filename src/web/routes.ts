import { randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import { authenticate } from '../auth.js';
import { withActor, type Identity } from '../db.js';
import { HttpError, fail } from '../errors.js';
import {
  issueAgentCredential, listAgents, revokeAgentCredential,
} from '../services/agents.js';
import { listAudit, verifyAuditChain } from '../services/audit.js';
import { decideAmbiguity, listAmbiguities, listEntities } from '../services/entities.js';
import { getKnowledge, listRevisions, modifyRevision, search } from '../services/knowledge.js';
import { approve, getReviewTask, listReviewTasks, quarantine, reject, release } from '../services/reviews.js';
import { badge, html, layout } from './html.js';

const SESSION_COOKIE = 'cb_session';
const CSRF_COOKIE = 'cb_csrf';
const COOKIE_MAX_AGE = 8 * 60 * 60;

type FormBody = Record<string, string | undefined>;

/** Rendered response, applied only after the transaction has committed. */
interface UiResponse {
  status: number;
  body?: string;
  location?: string;
  cookies?: string[];
}

function cookies(request: FastifyRequest): Record<string, string> {
  const jar: Record<string, string> = {};
  for (const part of (request.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) jar[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return jar;
}

function cookie(name: string, value: string, httpOnly: boolean): string {
  return `${name}=${encodeURIComponent(value)}; Path=/ui; SameSite=Strict; Max-Age=${COOKIE_MAX_AGE}${httpOnly ? '; HttpOnly' : ''}`;
}

async function identityOf(pool: Pool, request: FastifyRequest): Promise<Identity | null> {
  const token = cookies(request)[SESSION_COOKIE];
  if (!token) return null;
  try {
    return await authenticate(pool, `Bearer ${token}`);
  } catch {
    return null;
  }
}

/** Double-submit cookie: the hidden form field must match the cookie. */
function assertCsrf(request: FastifyRequest): void {
  const jar = cookies(request);
  const token = (request.body as FormBody | undefined)?.csrf;
  if (!jar[CSRF_COOKIE] || !token || jar[CSRF_COOKIE] !== token) fail('FORBIDDEN', 'invalid csrf token');
}

export function registerWebUi(app: FastifyInstance, pool: Pool): void {
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_request, body, done) => {
    done(null, Object.fromEntries(new URLSearchParams(String(body))));
  });

  const page = (status: number, options: Parameters<typeof layout>[0]): UiResponse =>
    ({ status, body: layout(options) });
  const redirect = (location: string, cookieHeaders?: string[]): UiResponse =>
    ({ status: 303, location, cookies: cookieHeaders });

  function send(reply: FastifyReply, response: UiResponse): FastifyReply {
    if (response.cookies) reply.header('set-cookie', response.cookies);
    if (response.location) reply.header('location', response.location);
    reply.code(response.status);
    if (response.body === undefined) return reply.send();
    return reply.type('text/html; charset=utf-8').send(response.body);
  }

  const authed = (
    handler: (identity: Identity, request: FastifyRequest, reply: FastifyReply, client: PoolClient) => Promise<UiResponse>,
  ) => async (request: FastifyRequest, reply: FastifyReply) => {
    const identity = await identityOf(pool, request);
    if (!identity) return send(reply, redirect('/ui/login'));
    try {
      // The response is sent only after this transaction commits.
      const response = await withActor(pool, identity, (client) => handler(identity, request, reply, client));
      return send(reply, response);
    } catch (error) {
      if (error instanceof HttpError) {
        return send(reply, page(error.status, {
          title: 'Error',
          identity,
          csrf: cookies(request)[CSRF_COOKIE],
          body: html`<h1>${error.code}</h1><p class="error">${error.message}</p><p><a href="/ui">Back to overview</a></p>`,
        }));
      }
      throw error;
    }
  };

  app.get('/ui/login', async (_request, reply) => send(reply, page(200, {
    title: 'Sign in',
    body: html`<h1>Sign in</h1>
      <p>Paste an API token issued by <code>npm run bootstrap</code> or <code>POST /v1/tokens</code>.</p>
      <form method="post" action="/ui/login">
        <label>API token <input type="password" name="token" required autofocus></label>
        <button type="submit">Sign in</button>
      </form>`,
  })));

  app.post('/ui/login', async (request, reply) => {
    const token = String((request.body as FormBody | undefined)?.token ?? '');
    try {
      await authenticate(pool, `Bearer ${token}`);
    } catch {
      return send(reply, page(401, {
        title: 'Sign in',
        body: html`<p class="error">Invalid or expired token.</p><p><a href="/ui/login">Try again</a></p>`,
      }));
    }
    return send(reply, redirect('/ui', [
      cookie(SESSION_COOKIE, token, true),
      cookie(CSRF_COOKIE, randomBytes(24).toString('base64url'), true),
    ]));
  });

  app.post('/ui/logout', authed(async (_identity, request) => {
    assertCsrf(request);
    return redirect('/ui/login', [cookie(SESSION_COOKIE, '', true), cookie(CSRF_COOKIE, '', true)]);
  }));

  app.get('/ui', authed(async (identity, request, _reply, client) => {
    const workspaces = await client.query(`SELECT workspace_id, kind, name, visibility FROM workspaces ORDER BY name`);
    const pending = await client.query(
      `SELECT count(*)::int AS n FROM review_tasks WHERE status IN ('CREATED','ASSIGNED','IN_PROGRESS')`,
    );
    return page(200, {
      title: 'Overview',
      identity,
      csrf: cookies(request)[CSRF_COOKIE],
      body: html`<h1>Overview</h1>
        <p><a href="/ui/review">Review queue</a> (${pending.rows[0].n} pending) · <a href="/ui/search">Search</a></p>
        <h2>Workspaces</h2>
        <table>
          <tr><th>Name</th><th>Kind</th><th>Visibility</th></tr>
          ${workspaces.rows.map((w: any) => html`<tr><td>${w.name}</td><td>${w.kind}</td><td>${w.visibility}</td></tr>`)}
        </table>`,
    });
  }));

  app.get('/ui/search', authed(async (identity, request, _reply, client) => {
    const q = String((request.query as { q?: string }).q ?? '');
    const found = q
      ? await search(client, identity, { query: q }) as { results: any[] }
      : { results: [] };
    return page(200, {
      title: 'Search',
      identity,
      csrf: cookies(request)[CSRF_COOKIE],
      body: html`<h1>Search</h1>
        <form method="get" action="/ui/search">
          <input type="search" name="q" value="${q}" placeholder="Search knowledge">
          <button type="submit">Search</button>
        </form>
        ${q ? html`<p class="muted">${found.results.length} result(s) for “${q}”</p>` : ''}
        <table>
          ${found.results.map((r: any) => html`<tr>
            <td><a href="/ui/knowledge/${r.knowledge_id}">${r.title}</a></td>
            <td>${badge(r.status)}</td>
            <td>${String(r.content).slice(0, 160)}</td>
          </tr>`)}
        </table>`,
    });
  }));

  app.get('/ui/knowledge/:id', authed(async (identity, request, _reply, client) => {
    const id = String((request.params as { id: string }).id);
    const item = await getKnowledge(client, id) as any;
    const revisions = await listRevisions(client, id) as any[];
    const workspace = await client.query(`SELECT kind, name FROM workspaces WHERE workspace_id=$1`, [item.workspace_id]);
    const ws = workspace.rows[0];
    return page(200, {
      title: item.revision?.title ?? 'Knowledge',
      identity,
      csrf: cookies(request)[CSRF_COOKIE],
      body: html`<h1>${item.revision?.title ?? 'Knowledge'}</h1>
        <p>${badge(item.status)}
          ${ws?.kind === 'PERSONAL' ? html`<span class="badge danger">PRIVATE</span>` : ''}
          <small class="muted">${ws?.name ?? ''}</small></p>
        ${item.revision ? html`
          <p>Content hash: <code>${item.revision.content_hash}</code></p>
          <pre>${item.revision.content}</pre>
          <h2>Claims</h2>
          <table>${item.claims.map((c: any) => html`<tr><td>${c.predicate}</td><td>${c.object_kind}</td></tr>`)}</table>
          <h2>Evidence</h2>
          <table>${item.evidence.map((e: any) => html`<tr><td><code>${e.quote}</code></td><td>${e.source_title ?? ''}</td><td>${e.status}</td></tr>`)}</table>`
        : html`<p class="muted">No approved revision yet.</p>`}
        <h2>Revisions</h2>
        <table>${revisions.map((r: any) => html`<tr>
          <td>v${r.revision_number}</td><td>${badge(r.status)}</td><td><code>${r.content_hash}</code></td>
        </tr>`)}</table>
        ${item.status === 'QUARANTINED' ? html`
          <h2>Release</h2>
          <form method="post" action="/ui/knowledge/${id}/release">
            <input type="hidden" name="csrf" value="${cookies(request)[CSRF_COOKIE] ?? ''}">
            <label>Security rationale <textarea name="securityRationale" required></textarea></label>
            <button type="submit">Release (returns to review)</button>
          </form>` : ''}
        <p><a href="/ui/search">Back to search</a></p>`,
    });
  }));

  app.post('/ui/knowledge/:id/release', authed(async (identity, request, _reply, client) => {
    assertCsrf(request);
    const id = String((request.params as { id: string }).id);
    const body = (request.body ?? {}) as FormBody;
    await release(client, identity, id, body.securityRationale ?? '');
    return redirect(`/ui/knowledge/${id}`);
  }));

  app.get('/ui/entities', authed(async (identity, request, _reply, client) => {
    const entities = await listEntities(client) as any[];
    const ambiguities = await listAmbiguities(client) as any[];
    const csrf = cookies(request)[CSRF_COOKIE] ?? '';
    return page(200, {
      title: 'Entities',
      identity,
      csrf,
      body: html`<h1>Entities</h1>
        <h2>Open ambiguities (${ambiguities.length})</h2>
        ${ambiguities.length === 0 ? html`<p class="muted">No unresolved aliases.</p>` : ambiguities.map((a: any) => html`
          <section>
            <h3>“${a.raw_alias}”</h3>
            <p class="muted">candidates: ${a.candidates.map((c: any) => c.entityName).join(', ')}</p>
            <form method="post" action="/ui/entities/resolve">
              <input type="hidden" name="csrf" value="${csrf}">
              <input type="hidden" name="aliasHash" value="${a.alias_hash}">
              <select name="entityId">
                ${a.candidates.map((c: any) => html`<option value="${c.entityId}">${c.entityName} (${c.entityType})</option>`)}
              </select>
              <button type="submit">Resolve to this entity</button>
            </form>
            <form method="post" action="/ui/entities/dismiss">
              <input type="hidden" name="csrf" value="${csrf}">
              <input type="hidden" name="aliasHash" value="${a.alias_hash}">
              <button type="submit">Dismiss</button>
            </form>
          </section>`)}
        <h2>Entities (${entities.length})</h2>
        <table>
          <tr><th>Name</th><th>Type</th><th>Status</th></tr>
          ${entities.map((e: any) => html`<tr><td>${e.canonical_name}</td><td>${e.type}</td><td>${badge(e.status)}</td></tr>`)}
        </table>`,
    });
  }));

  app.post('/ui/entities/resolve', authed(async (identity, request, _reply, client) => {
    assertCsrf(request);
    const body = (request.body ?? {}) as FormBody;
    await decideAmbiguity(client, identity, body.aliasHash ?? '', { entityId: body.entityId ?? '' });
    return redirect('/ui/entities');
  }));

  app.post('/ui/entities/dismiss', authed(async (identity, request, _reply, client) => {
    assertCsrf(request);
    const body = (request.body ?? {}) as FormBody;
    await decideAmbiguity(client, identity, body.aliasHash ?? '', { dismiss: true });
    return redirect('/ui/entities');
  }));

  app.get('/ui/agents', authed(async (identity, request, _reply, client) => {
    const agents = await listAgents(client) as any[];
    const credentials = await client.query(
      `SELECT credential_id, agent_id, token_prefix, scopes, expires_at, revoked_at, created_at
         FROM agent_credentials ORDER BY created_at DESC`,
    );
    const csrf = cookies(request)[CSRF_COOKIE] ?? '';
    return page(200, {
      title: 'Agents',
      identity,
      csrf,
      body: html`<h1>Agents</h1>
        ${agents.length === 0 ? html`<p class="muted">No agents registered. Create one with <code>POST /v1/agents</code>.</p>` : ''}
        ${agents.map((agent: any) => html`
          <section>
            <h2>${agent.name} ${badge(agent.status)}</h2>
            <p class="muted">limits: ${agent.request_limit_per_min}/min · ${agent.token_limit_per_day} tokens/day · USD ${agent.cost_limit_usd_day}/day</p>
            <table>
              <tr><th>Credential</th><th>Scopes</th><th>Expires</th><th>State</th><th></th></tr>
              ${credentials.rows.filter((c: any) => c.agent_id === agent.agent_id).map((c: any) => html`<tr>
                <td><code>${c.token_prefix}…</code></td>
                <td>${(c.scopes as string[]).join(', ')}</td>
                <td>${new Date(c.expires_at).toISOString().slice(0, 10)}</td>
                <td>${c.revoked_at ? badge('REJECTED') : badge('APPROVED')}</td>
                <td>${c.revoked_at ? '' : html`<form method="post" action="/ui/agents/${agent.agent_id}/credentials/${c.credential_id}/revoke">
                  <input type="hidden" name="csrf" value="${csrf}">
                  <button type="submit">Revoke</button>
                </form>`}</td>
              </tr>`)}
            </table>
            <form method="post" action="/ui/agents/${agent.agent_id}/credentials">
              <input type="hidden" name="csrf" value="${csrf}">
              <button type="submit">Issue credential</button>
            </form>
          </section>`)}`,
    });
  }));

  app.post('/ui/agents/:id/credentials', authed(async (identity, request, _reply, client) => {
    assertCsrf(request);
    const id = String((request.params as { id: string }).id);
    const issued = await issueAgentCredential(client, identity, id, 30);
    return page(201, {
      title: 'Credential issued',
      identity,
      csrf: cookies(request)[CSRF_COOKIE],
      body: html`<h1>Credential issued</h1>
        <p class="error">Copy it now: it is shown once and only its hash is stored.</p>
        <pre>${issued.token}</pre>
        <p class="muted">scopes: ${issued.scopes.join(', ')} · expires ${issued.expiresAt}</p>
        <p><a href="/ui/agents">Back to agents</a></p>`,
    });
  }));

  app.post('/ui/agents/:id/credentials/:credentialId/revoke', authed(async (identity, request, _reply, client) => {
    assertCsrf(request);
    const params = request.params as { id: string; credentialId: string };
    await revokeAgentCredential(client, identity, params.id, params.credentialId);
    return redirect('/ui/agents');
  }));

  app.get('/ui/usage', authed(async (identity, request, _reply, client) => {
    const mayAudit = await client.query(`SELECT has_permission('audit', NULL) AS allowed`);
    const isAdmin = Boolean(mayAudit.rows[0]?.allowed);
    const rows = isAdmin
      ? (await client.query(
          `SELECT u.agent_id, a.name, u.window_start, u.requests, u.tokens, u.cost_usd
             FROM usage_counters u JOIN agents a ON a.agent_id = u.agent_id
            ORDER BY u.window_start DESC, a.name LIMIT 200`,
        )).rows
      : [];
    return page(200, {
      title: 'Usage',
      identity,
      csrf: cookies(request)[CSRF_COOKIE],
      body: html`<h1>Usage &amp; cost</h1>
        ${isAdmin ? (rows.length === 0 ? html`<p class="muted">No usage recorded yet.</p>` : html`
          <table>
            <tr><th>Agent</th><th>Window</th><th>Requests</th><th>Tokens</th><th>Cost (USD)</th></tr>
            ${rows.map((r: any) => html`<tr>
              <td>${r.name}</td>
              <td>${new Date(r.window_start).toISOString().slice(0, 16)}</td>
              <td>${r.requests}</td><td>${r.tokens}</td><td>${r.cost_usd}</td>
            </tr>`)}
          </table>`)
        : html`<p class="muted">Usage and cost details require an administrator (audit) role.</p>`}`,
    });
  }));

  app.get('/ui/permissions', authed(async (identity, request, _reply, client) => {
    const members = await client.query(
      `SELECT m.role, m.revoked_at, u.email, u.user_id
         FROM organization_members m JOIN users u ON u.user_id = m.user_id ORDER BY u.email`,
    );
    const workspaceRoles = await client.query(
      `SELECT w.name AS workspace, wm.role, u.email
         FROM workspace_members wm
         JOIN workspaces w ON w.workspace_id = wm.workspace_id
         JOIN users u ON u.user_id = wm.user_id
        WHERE wm.revoked_at IS NULL ORDER BY w.name, u.email`,
    );
    const grants = await client.query(
      `SELECT a.name AS agent, g.workspace_id, g.permissions, g.revoked_at
         FROM access_grants g JOIN agents a ON a.agent_id = g.agent_id ORDER BY a.name`,
    );
    const mayAudit = await client.query(`SELECT has_permission('audit', NULL) AS allowed`);
    if (!mayAudit.rows[0]?.allowed) fail('FORBIDDEN', 'permissions require an administrator role');
    return page(200, {
      title: 'Permissions',
      identity,
      csrf: cookies(request)[CSRF_COOKIE],
      body: html`<h1>Permissions</h1>
        <h2>Organization members</h2>
        <table><tr><th>Email</th><th>Role</th><th>State</th></tr>
          ${members.rows.map((m: any) => html`<tr><td>${m.email}</td><td>${m.role}</td><td>${m.revoked_at ? 'revoked' : 'active'}</td></tr>`)}
        </table>
        <h2>Workspace roles</h2>
        <table><tr><th>Workspace</th><th>Email</th><th>Role</th></tr>
          ${workspaceRoles.rows.map((w: any) => html`<tr><td>${w.workspace}</td><td>${w.email}</td><td>${w.role}</td></tr>`)}
        </table>
        <h2>Agent grants</h2>
        <table><tr><th>Agent</th><th>Workspace</th><th>Permissions</th><th>State</th></tr>
          ${grants.rows.map((g: any) => html`<tr><td>${g.agent}</td><td>${String(g.workspace_id ?? 'all')}</td><td>${(g.permissions as string[]).join(', ')}</td><td>${g.revoked_at ? 'revoked' : 'active'}</td></tr>`)}
        </table>`,
    });
  }));

  app.get('/ui/audit', authed(async (identity, request, _reply, client) => {
    const mayAudit = await client.query(`SELECT has_permission('audit', NULL) AS allowed`);
    // Verifying the chain over a RLS-filtered slice would report false breaks.
    const chain = mayAudit.rows[0]?.allowed ? await verifyAuditChain(client) : null;
    const events = await listAudit(client, { limit: 100 }) as any[];
    return page(200, {
      title: 'Audit',
      identity,
      csrf: cookies(request)[CSRF_COOKIE],
      body: html`<h1>Audit history</h1>
        <p>${chain
          ? (chain.brokenLinks === 0
            ? html`<span class="badge ok">chain verified</span>`
            : html`<span class="badge danger">chain broken (${chain.brokenLinks})</span>`)
          : html`<span class="badge muted">your own events only</span>`}
          <small class="muted">${chain ? `${chain.events} event(s) visible to you` : 'chain verification requires an administrator role'}; showing the latest ${events.length}.</small></p>
        <table>
          <tr><th>Seq</th><th>When</th><th>Actor</th><th>Action</th><th>Target</th><th>Event hash</th></tr>
          ${events.map((e: any) => html`<tr>
            <td>${e.seq}</td>
            <td>${new Date(e.occurred_at).toISOString().slice(0, 19)}</td>
            <td>${e.actor_type}</td>
            <td>${e.action}</td>
            <td>${e.target_type} ${String(e.target_id ?? '').slice(0, 8)}</td>
            <td><code>${String(e.event_hash).slice(0, 16)}…</code></td>
          </tr>`)}
        </table>
        <p class="muted">Events are append-only and hash-chained; they can never be edited or deleted.</p>`,
    });
  }));

  app.get('/ui/maintenance', authed(async (identity, request, _reply, client) => {
    const mayAudit = await client.query(`SELECT has_permission('audit', NULL) AS allowed`);
    const isAdmin = Boolean(mayAudit.rows[0]?.allowed);
    const jobs = isAdmin
      ? (await client.query(`SELECT status::text AS status, count(*)::int AS n FROM jobs GROUP BY 1 ORDER BY 1`)).rows
      : [];
    const expired = isAdmin
      ? (await client.query(`SELECT count(*)::int AS n FROM jobs WHERE status='RUNNING' AND lease_expires_at < now()`)).rows[0].n
      : 0;
    const sources = (await client.query(`SELECT count(*)::int AS n FROM sources`)).rows[0].n;
    return page(200, {
      title: 'Maintenance',
      identity,
      csrf: cookies(request)[CSRF_COOKIE],
      body: html`<h1>Maintenance & health</h1>
        <p>Sources: <strong>${sources}</strong></p>
        ${isAdmin ? html`
          <h2>Jobs</h2>
          <table><tr><th>Status</th><th>Count</th></tr>
            ${jobs.map((j: any) => html`<tr><td>${j.status}</td><td>${j.n}</td></tr>`)}
          </table>
          <p>${expired > 0
            ? html`<span class="badge warn">${expired} expired lease(s)</span> the worker reaps them within 30 s.`
            : html`<span class="badge ok">no expired leases</span>`}</p>`
        : html`<p class="muted">Job and lease details require an administrator (audit) role.</p>`}`,
    });
  }));

  app.get('/ui/review', authed(async (identity, request, _reply, client) => {
    const tasks = await listReviewTasks(client) as any[];
    return page(200, {
      title: 'Review queue',
      identity,
      csrf: cookies(request)[CSRF_COOKIE],
      body: html`<h1>Review queue</h1>
        ${tasks.length === 0 ? html`<p class="muted">Queue clear.</p>` : html`
          <table>
            <tr><th>Title</th><th>Status</th><th>Hash</th></tr>
            ${tasks.map((t: any) => html`<tr>
              <td><a href="/ui/review/${t.review_task_id}">${t.title}</a></td>
              <td>${badge(t.status)}</td>
              <td><code>${String(t.content_hash).slice(0, 16)}…</code></td>
            </tr>`)}
          </table>`}`,
    });
  }));

  app.get('/ui/review/:id', authed(async (identity, request, _reply, client) => {
    const id = String((request.params as { id: string }).id);
    const task = await getReviewTask(client, id) as any;
    const csrf = cookies(request)[CSRF_COOKIE] ?? '';
    return page(200, {
      title: `Review ${task.title}`,
      identity,
      csrf,
      body: html`<h1>Review: ${task.title}</h1>
        <p>${badge(task.status)} <small class="muted">workspace ${task.workspace_id}</small></p>
        <p>Content hash (exact): <code>${task.content_hash}</code></p>
        <pre>${task.content}</pre>
        <h2>Claims</h2>
        <table>${task.claims.map((c: any) => html`<tr><td>${c.predicate}</td><td>${c.object_kind}</td></tr>`)}</table>
        <h2>Evidence</h2>
        <table>${task.evidence.map((e: any) => html`<tr><td><code>${e.quote}</code></td><td>${e.source_title ?? ''}</td></tr>`)}</table>
        <h2>Decision</h2>
        <form method="post" action="/ui/review/${id}/approve">
          <input type="hidden" name="csrf" value="${csrf}">
          <input type="hidden" name="expectedCurrentRevisionId" value="${task.current_revision_id ?? ''}">
          <label>Comment <input name="comment"></label>
          <button type="submit">Approve this exact hash</button>
        </form>
        <form method="post" action="/ui/review/${id}/reject">
          <input type="hidden" name="csrf" value="${csrf}">
          <label>Rationale <textarea name="rationale" required></textarea></label>
          <button type="submit">Reject</button>
        </form>
        <form method="post" action="/ui/review/${id}/modify">
          <input type="hidden" name="csrf" value="${csrf}">
          <label>Modified title <input name="title" value="${task.title}"></label>
          <label>Modified content <textarea name="content">${task.content}</textarea></label>
          <label>Comment <input name="comment" required></label>
          <button type="submit">Modify (creates a new revision)</button>
        </form>
        <form method="post" action="/ui/review/${id}/quarantine">
          <input type="hidden" name="csrf" value="${csrf}">
          <label>Security rationale <textarea name="securityRationale" required></textarea></label>
          <button type="submit">Quarantine</button>
        </form>`,
    });
  }));

  app.post('/ui/review/:id/modify', authed(async (identity, request, _reply, client) => {
    assertCsrf(request);
    const id = String((request.params as { id: string }).id);
    const body = (request.body ?? {}) as FormBody;
    await modifyRevision(client, identity, id, {
      title: body.title || undefined,
      content: body.content || undefined,
      comment: body.comment ?? '',
    });
    return redirect('/ui/review');
  }));

  app.post('/ui/review/:id/quarantine', authed(async (identity, request, _reply, client) => {
    assertCsrf(request);
    const id = String((request.params as { id: string }).id);
    const body = (request.body ?? {}) as FormBody;
    await quarantine(client, identity, id, body.securityRationale ?? '');
    return redirect('/ui/review');
  }));

  app.post('/ui/review/:id/approve', authed(async (identity, request, _reply, client) => {
    assertCsrf(request);
    const id = String((request.params as { id: string }).id);
    const body = (request.body ?? {}) as FormBody;
    const expected = body.expectedCurrentRevisionId ? body.expectedCurrentRevisionId : null;
    await approve(client, identity, id, expected, body.comment || undefined);
    return redirect('/ui/review');
  }));

  app.post('/ui/review/:id/reject', authed(async (identity, request, _reply, client) => {
    assertCsrf(request);
    const id = String((request.params as { id: string }).id);
    const body = (request.body ?? {}) as FormBody;
    await reject(client, identity, id, body.rationale ?? '');
    return redirect('/ui/review');
  }));
}
