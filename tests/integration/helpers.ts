import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { LocalKms } from '../../src/crypto/kms.js';
import { DeterministicEmbeddingProvider } from '../../src/services/embeddings.js';

function loadEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const line of readFileSync(resolve(process.cwd(), 'tests/.env.test'), 'utf8').split('\n')) {
    if (!line || line.startsWith('#')) continue;
    const i = line.indexOf('=');
    if (i > 0) env[line.slice(0, i)] = line.slice(i + 1);
  }
  return env;
}

export const env = loadEnv();
// The deterministic provider exercises the pipeline without any real model;
// tests that need "no provider" build their own app instance.
export const app: FastifyInstance = buildApp(env.DATABASE_URL!, {
  embeddingProvider: new DeterministicEmbeddingProvider(),
  kms: new LocalKms(Buffer.alloc(32, 3)),
});
export const admin = new pg.Pool({ connectionString: env.ADMIN_DATABASE_URL, max: 4 });

export const ORG_ID = env.ORG_ID!;
export const OTHER_ORG_ID = env.OTHER_ORG!;
export const GLOBAL_WS = env.GLOBAL_WS!;
export const PROJECT_WS = env.PROJECT_WS!;
export const PERSONAL_WS = env.PERSONAL_WS!;

export const OWNER_TOKEN = env.OWNER_TOKEN!;
export const REVIEWER_TOKEN = env.REVIEWER_TOKEN!;
export const MEMBER_TOKEN = env.MEMBER_TOKEN!;
export const OTHER_TOKEN = env.OTHER_TOKEN!;

let counter = 0;
/** Unique per test, so files can share one database safely. */
export function unique(prefix: string): string {
  counter += 1;
  return `${prefix}-${Date.now()}-${counter}`;
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export interface ApiResponse<T = any> {
  status: number;
  body: T;
  headers: Record<string, string | string[] | undefined>;
}

export async function api<T = any>(
  method: 'GET' | 'POST',
  url: string,
  token?: string,
  payload?: unknown,
  headers: Record<string, string> = {},
): Promise<ApiResponse<T>> {
  const res = await app.inject({
    method,
    url,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
    payload: payload as never,
  });
  let body: T;
  try {
    body = res.json() as T;
  } catch {
    body = res.body as unknown as T;
  }
  return { status: res.statusCode, body, headers: res.headers };
}

export interface SeededActor {
  userId: string;
  token: string;
  role: string;
}

/**
 * Test fixture only: creates a user, org membership and an API token directly.
 * The application itself can never do this -- bootstrap is the only production
 * path, and it runs outside the runtime role.
 */
export async function seedActor(options: {
  role: string;
  orgId?: string;
  email?: string;
  expiresAt?: string;
  revokedAt?: string;
}): Promise<SeededActor> {
  const orgId = options.orgId ?? ORG_ID;
  const userId = randomUUID();
  const email = options.email ?? `${unique('user')}@test.local`;
  const token = `cbk_${randomBytes(32).toString('base64url')}`;
  await admin.query(
    `INSERT INTO users(user_id, organization_id, email, display_name) VALUES ($1,$2,$3,$3)`,
    [userId, orgId, email],
  );
  await admin.query(
    `INSERT INTO organization_members(organization_id, user_id, role) VALUES ($1,$2,$3)`,
    [orgId, userId, options.role],
  );
  await admin.query(
    `INSERT INTO api_tokens(organization_id, actor_type, actor_id, token_prefix, token_hash, scopes, expires_at, revoked_at)
     VALUES ($1,'USER',$2,$3,$4,'["*"]'::jsonb, coalesce($5::timestamptz, now() + interval '1 day'), $6::timestamptz)`,
    [orgId, userId, token.slice(0, 12), sha256Hex(token), options.expiresAt ?? null, options.revokedAt ?? null],
  );
  return { userId, token, role: options.role };
}

/** Test fixture only: seeds a token whose actor type is not USER (e.g. AGENT). */
export async function seedActorToken(actorType: 'AGENT' | 'SERVICE' | 'SYSTEM'): Promise<string> {
  const token = `cbk_${randomBytes(32).toString('base64url')}`;
  const actorId = randomUUID();
  if (actorType === 'AGENT') {
    // AGENT tokens must correspond to a live agent row to authenticate.
    await admin.query(
      `INSERT INTO agents(agent_id, organization_id, name, owner_user_id)
       VALUES ($1,$2,$3,(SELECT user_id FROM users WHERE email='owner@company.test'))`,
      [actorId, ORG_ID, `seed agent ${actorId.slice(0, 8)}`],
    );
  }
  await admin.query(
    `INSERT INTO api_tokens(organization_id, actor_type, actor_id, token_prefix, token_hash, scopes, expires_at)
     VALUES ($1,$2,$3,$4,$5,'["*"]'::jsonb, now() + interval '1 day')`,
    [ORG_ID, actorType, actorId, token.slice(0, 12), sha256Hex(token)],
  );
  return token;
}

export interface Context {
  organizationId: string;
  actorType: string;
  actorId: string;
  workspaceId?: string | null;
}

/**
 * Runs fn as the real runtime role (app_login) inside one transaction with the
 * same transaction-scoped context the API sets -- used to prove RLS behavior
 * that the API surface cannot express (tampered rows, denied updates).
 */
async function applyContext(client: pg.Client, context: Context): Promise<void> {
  await client.query(
    `SELECT set_config('app.organization_id',$1,true),
            set_config('app.actor_type',$2,true),
            set_config('app.actor_id',$3,true),
            set_config('app.workspace_id',$4,true),
            set_config('app.request_id',$5,true)`,
    [context.organizationId, context.actorType, context.actorId, context.workspaceId ?? '', randomUUID()],
  );
}

export async function asRuntime<T>(context: Context, fn: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: env.DATABASE_URL });
  await client.connect();
  try {
    await client.query('BEGIN');
    await applyContext(client, context);
    return await fn(client);
  } finally {
    await client.query('ROLLBACK').catch(() => {});
    await client.end();
  }
}

/** Like asRuntime but commits the transaction (for job/ingestion state machines). */
export async function asCommitted<T>(context: Context, fn: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: env.DATABASE_URL });
  await client.connect();
  try {
    await client.query('BEGIN');
    await applyContext(client, context);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    await client.end();
  }
}

export interface OpenActor {
  client: pg.Client;
  context: Context;
  commit: () => Promise<void>;
  rollback: () => Promise<void>;
}

/** Opens a transaction that stays open (for lock/skip-locked concurrency tests). */
export async function openActor(context: Context): Promise<OpenActor> {
  const client = new pg.Client({ connectionString: env.DATABASE_URL });
  await client.connect();
  await client.query('BEGIN');
  await applyContext(client, context);
  return {
    client,
    context,
    commit: async () => { await client.query('COMMIT'); await client.end(); },
    rollback: async () => { await client.query('ROLLBACK').catch(() => {}); await client.end(); },
  };
}

/** Context for a token holder, looked up server-side (never from client input). */
export async function contextFor(token: string, workspaceId?: string): Promise<Context> {
  const row = await admin.query(
    `SELECT organization_id, actor_type, actor_id FROM api_tokens WHERE token_hash=$1`,
    [sha256Hex(token)],
  );
  const r = row.rows[0];
  return { organizationId: r.organization_id, actorType: r.actor_type, actorId: r.actor_id, workspaceId };
}

export async function createWorkspace(options: {
  orgId?: string;
  kind: 'GLOBAL' | 'PROJECT' | 'PERSONAL';
  ownerUserId?: string;
  name?: string;
}): Promise<string> {
  const workspaceId = randomUUID();
  const orgId = options.orgId ?? ORG_ID;
  await admin.query(
    `INSERT INTO workspaces(workspace_id, organization_id, kind, slug, name, visibility, owner_user_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [
      workspaceId,
      orgId,
      options.kind,
      unique('ws'),
      options.name ?? `Workspace ${workspaceId.slice(0, 8)}`,
      options.kind === 'PERSONAL' ? 'PRIVATE' : options.kind === 'GLOBAL' ? 'ORGANIZATION' : 'WORKSPACE',
      options.ownerUserId ?? null,
    ],
  );
  return workspaceId;
}

export async function addWorkspaceMember(workspaceId: string, userId: string, role: string): Promise<void> {
  await admin.query(
    `INSERT INTO workspace_members(organization_id, workspace_id, user_id, role)
     VALUES ((SELECT organization_id FROM workspaces WHERE workspace_id=$1), $1, $2, $3)`,
    [workspaceId, userId, role],
  );
}

/** Creates a source through the API and returns the revision id to cite as evidence. */
export async function createSource(token: string, workspaceId: string, content?: string): Promise<{ sourceRevisionId: string; sourceId: string }> {
  const text = content ?? `Source content ${unique('src')}`;
  const res = await api('POST', '/v1/sources', token, { workspaceId, title: unique('Source'), content: text });
  if (res.status !== 201) throw new Error(`source create failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
}

export async function createEntity(token: string, workspaceId: string, alias?: string): Promise<{ entityId: string; alias: string }> {
  const name = alias ?? unique('Entity');
  const res = await api('POST', '/v1/entities', token, {
    workspaceId,
    type: 'CONCEPT',
    canonicalName: name,
    alias: name,
  });
  if (res.status !== 201) throw new Error(`entity create failed: ${res.status} ${JSON.stringify(res.body)}`);
  return { entityId: res.body.entityId, alias: name };
}

export interface ProposalOptions {
  workspaceId?: string;
  type?: 'FACT' | 'NOTE' | 'PLAYBOOK' | 'DECISION';
  title?: string;
  content?: string;
  language?: string;
  evidence?: boolean;
  claims?: boolean;
  alias?: string;
  entityMentions?: string[];
  validFrom?: string | null;
  idemKey?: string;
}

export async function createProposal(
  token: string,
  options: ProposalOptions = {},
): Promise<ApiResponse> {
  const workspaceId = options.workspaceId ?? GLOBAL_WS;
  const alias = options.alias ?? (await createEntity(OWNER_TOKEN, GLOBAL_WS)).alias;
  const source = options.evidence === false ? null : await createSource(token, workspaceId);
  const payload: Record<string, unknown> = {
    workspaceId,
    type: options.type ?? 'NOTE',
    title: options.title ?? unique('Proposal'),
    content: options.content ?? unique('Content'),
    language: options.language,
    entityMentions: options.entityMentions ?? [alias],
    validFrom: options.validFrom ?? undefined,
  };
  if (options.claims !== false) {
    payload.claims = [{
      subjectAlias: alias,
      predicate: 'relates_to',
      objectKind: 'STRING',
      objectLiteral: { value: 'object' },
    }];
  }
  if (source) {
    payload.evidence = [{
      sourceRevisionId: source.sourceRevisionId,
      locator: { kind: 'text', charStart: 0, charEnd: 200 },
      // createSource always starts its text with this prefix: a verifiable quote.
      quote: 'Source content',
    }];
  }
  return api('POST', '/v1/knowledge/proposals', token, payload, {
    'idempotency-key': options.idemKey ?? randomUUID(),
  });
}

export async function findTaskFor(knowledgeId: string, token = REVIEWER_TOKEN): Promise<any> {
  const tasks = await api('GET', '/v1/review-tasks', token);
  if (tasks.status !== 200) throw new Error(`review queue failed: ${tasks.status}`);
  return tasks.body.find((t: any) => t.target_id === knowledgeId);
}

export async function createApprovedItem(token: string, options: ProposalOptions = {}): Promise<{ knowledgeId: string; revisionId: string; contentHash: string }> {
  const proposal = await createProposal(token, options);
  if (proposal.status !== 202) throw new Error(`proposal failed: ${proposal.status} ${JSON.stringify(proposal.body)}`);
  const task = await findTaskFor(proposal.body.knowledgeId);
  if (!task) throw new Error('review task missing');
  const approval = await api('POST', `/v1/review-tasks/${task.review_task_id}/approve`, REVIEWER_TOKEN, {
    expectedCurrentRevisionId: null,
  });
  if (approval.status !== 200) throw new Error(`approval failed: ${approval.status} ${JSON.stringify(approval.body)}`);
  return proposal.body;
}

/** Signs into the web UI and returns the session cookie plus CSRF token. */
export async function uiLogin(token: string): Promise<{ cookie: string; csrf: string }> {
  const res = await api('POST', '/ui/login', undefined, new URLSearchParams({ token }).toString(), {
    'content-type': 'application/x-www-form-urlencoded',
  });
  if (res.status !== 303) throw new Error(`ui login failed: ${res.status}`);
  const setCookies = ([] as string[]).concat(res.headers['set-cookie'] ?? []).join('\n');
  const session = /cb_session=([^;]+)/.exec(setCookies)![1]!;
  const csrf = /cb_csrf=([^;]+)/.exec(setCookies)![1]!;
  return { cookie: `cb_session=${session}; cb_csrf=${csrf}`, csrf };
}

export async function closeAll(): Promise<void> {
  await app.close();
  await admin.end();
}
