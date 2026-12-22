/**
 * Phase 1 performance baseline.
 *
 * Seeds a realistic corpus into the disposable test database, then measures
 * in-process request latency (Fastify inject: routing + validation + SQL,
 * without the network stack).
 *
 * Usage: bash scripts/prepare-test-db.sh && npm run bench [-- --corpus 5000 --iterations 100]
 */
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import pg from 'pg';
import { buildApp } from '../src/app.js';
import { closePool } from '../src/db.js';

function loadEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const line of readFileSync(resolve(process.cwd(), 'tests/.env.test'), 'utf8').split('\n')) {
    if (!line || line.startsWith('#')) continue;
    const i = line.indexOf('=');
    if (i > 0) env[line.slice(0, i)] = line.slice(i + 1);
  }
  return env;
}

const arg = (name: string, fallback: number): number => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? Number(process.argv[i + 1]) : fallback;
};
const quote = (s: string): string => `'${s.replaceAll("'", "''")}'`;
const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');

const env = loadEnv();
const CORPUS = arg('corpus', 5000);
const ITERATIONS = arg('iterations', 100);
const QUERY_TERM = 'benchmarkacme';
const auth = (token: string) => ({ authorization: `Bearer ${token}` });

const app = buildApp(env.DATABASE_URL!);
const admin = new pg.Client({ connectionString: env.ADMIN_DATABASE_URL });
await admin.connect();
const ownerUserId = (await admin.query(`SELECT user_id FROM users WHERE email='owner@company.test'`)).rows[0].user_id;

// --- seed corpus -----------------------------------------------------------
console.log(`seeding ${CORPUS} approved knowledge items...`);
const seeded: string[] = [];
await admin.query('BEGIN');
await admin.query(`SELECT set_config('app.approval_helper','on',true)`);
for (let offset = 0; offset < CORPUS; offset += 500) {
  const n = Math.min(500, CORPUS - offset);
  const values: string[] = [];
  const batchItems: string[] = [];
  for (let i = 0; i < n; i++) {
    const item = randomUUID();
    const rev = randomUUID();
    seeded.push(item);
    batchItems.push(item);
    // ~5% of the corpus mentions the query term.
    const marker = i % 20 === 0 ? QUERY_TERM : 'ordinary';
    const title = `Bench item ${offset + i} ${marker}`;
    const content = `Lorem ipsum dolor sit amet, consectetur adipiscing elit. ${marker} context ${offset + i}. `
      + 'Sed do eiusmod tempor incididunt ut labore et dolore magna aliqua. '.repeat(8);
    values.push(`(
      '${item}','${env.ORG_ID}','${env.GLOBAL_WS}','FACT','APPROVED','UNVERIFIED_MANUAL','USER','${ownerUserId}',
      '${rev}',1,${quote(title)},${quote(content)},'en',${quote(sha256(title + content))},'USER','${ownerUserId}'
    )`);
  }
  const input = `(VALUES ${values.join(',')}) AS v(
    item, org, ws, type, status, authority, cb_type, cb_id,
    rev, revno, title, content, lang, hash, rev_cb_type, rev_cb_id)`;
  // Three statements: a data-modifying CTE cannot see another CTE's rows.
  await admin.query(`
    INSERT INTO knowledge_items(knowledge_id, organization_id, workspace_id, type, status, authority, created_by_type, created_by_id)
    SELECT item::uuid, org::uuid, ws::uuid, type::knowledge_type, 'PENDING_REVIEW', authority::authority_level, cb_type::actor_type, cb_id::uuid
      FROM ${input}`);
  await admin.query(`
    INSERT INTO knowledge_revisions(revision_id, organization_id, knowledge_id, revision_number, title, content, structured, language, content_hash, authority, status, created_by_type, created_by_id)
    SELECT rev::uuid, org::uuid, item::uuid, revno, title, content, '{}'::jsonb, lang, hash, authority::authority_level, 'APPROVED', rev_cb_type::actor_type, rev_cb_id::uuid
      FROM ${input}`);
  await admin.query(`
    UPDATE knowledge_items i SET current_revision_id = r.revision_id, status = 'APPROVED'
      FROM knowledge_revisions r
     WHERE r.knowledge_id = i.knowledge_id AND i.knowledge_id = ANY($1::uuid[])`,
  [batchItems]);
}
await admin.query('COMMIT');
await admin.query('ANALYZE');

// --- measure ---------------------------------------------------------------
async function report(name: string, run: () => Promise<number>): Promise<void> {
  for (let i = 0; i < 10; i++) await run(); // warmup
  const samples: number[] = [];
  for (let i = 0; i < ITERATIONS; i++) samples.push(await run());
  samples.sort((a, b) => a - b);
  const p = (q: number) => samples[Math.min(samples.length - 1, Math.floor(q * samples.length))].toFixed(2);
  console.log(`${name.padEnd(34)} p50 ${p(0.5).padStart(7)} ms   p95 ${p(0.95).padStart(7)} ms   p99 ${p(0.99).padStart(7)} ms`);
}
const timed = (fn: () => Promise<unknown>) => async (): Promise<number> => {
  const start = process.hrtime.bigint();
  await fn();
  return Number(process.hrtime.bigint() - start) / 1e6;
};

const someItem = seeded[Math.floor(seeded.length / 2)];
await report('search (lexical, 20 hits)', timed(async () => {
  const res = await app.inject({ method: 'GET', url: `/v1/knowledge?query=${QUERY_TERM}&limit=20`, headers: auth(env.OWNER_TOKEN!) });
  if (res.statusCode !== 200) throw new Error(`search ${res.statusCode} ${res.body}`);
  if ((res.json() as any).results.length === 0) throw new Error('search returned no results; corpus not searchable');
}));

await report('get knowledge by id', timed(async () => {
  const res = await app.inject({ method: 'GET', url: `/v1/knowledge/${someItem}`, headers: auth(env.OWNER_TOKEN!) });
  if (res.statusCode !== 200) throw new Error(`get ${res.statusCode} ${res.body}`);
}));

const source = await app.inject({
  method: 'POST', url: '/v1/sources', headers: auth(env.OWNER_TOKEN!),
  payload: { workspaceId: env.GLOBAL_WS, title: `bench source ${Date.now()}`, content: `bench source ${Date.now()}` },
});
const sourceRevisionId = (source.json() as any).sourceRevisionId;
const entityName = `Bench entity ${Date.now()}`;
const entity = await app.inject({
  method: 'POST', url: '/v1/entities', headers: auth(env.OWNER_TOKEN!),
  payload: { workspaceId: env.GLOBAL_WS, type: 'CONCEPT', canonicalName: entityName, alias: entityName },
});
if (entity.statusCode !== 201) throw new Error(`entity ${entity.statusCode} ${entity.body}`);

await report('create proposal (write)', timed(async () => {
  const res = await app.inject({
    method: 'POST', url: '/v1/knowledge/proposals',
    headers: { ...auth(env.OWNER_TOKEN!), 'idempotency-key': randomUUID() },
    payload: {
      workspaceId: env.GLOBAL_WS, type: 'NOTE', title: `bench proposal ${randomUUID()}`, content: 'bench content',
      entityMentions: [entityName],
      evidence: [{ sourceRevisionId, locator: { kind: 'text' }, quote: 'q' }],
    },
  });
  if (res.statusCode !== 202) throw new Error(`proposal ${res.statusCode} ${res.body}`);
}));

const created: string[] = [];
const taskIds: string[] = [];
for (let i = 0; i < ITERATIONS + 10; i++) {
  const res = await app.inject({
    method: 'POST', url: '/v1/knowledge/proposals',
    headers: { ...auth(env.OWNER_TOKEN!), 'idempotency-key': randomUUID() },
    payload: {
      workspaceId: env.GLOBAL_WS, type: 'NOTE', title: `bench approve ${i} ${randomUUID()}`, content: 'x',
      evidence: [{ sourceRevisionId, locator: { kind: 'text' }, quote: 'q' }],
    },
  });
  if (res.statusCode !== 202) throw new Error(`seed proposal ${res.statusCode} ${res.body}`);
  created.push((res.json() as any).knowledgeId);
}
const tasks = await admin.query(
  `SELECT review_task_id FROM review_tasks WHERE target_id = ANY($1::uuid[]) AND status='CREATED'`,
  [created],
);
taskIds.push(...tasks.rows.map((r) => r.review_task_id));
let approveIndex = 0;
await report('approve (review + CAS)', timed(async () => {
  const res = await app.inject({
    method: 'POST', url: `/v1/review-tasks/${taskIds[approveIndex++]}/approve`,
    headers: auth(env.REVIEWER_TOKEN!),
    payload: { expectedCurrentRevisionId: null },
  });
  if (res.statusCode !== 200) throw new Error(`approve ${res.statusCode} ${res.body}`);
}));

// --- reset -----------------------------------------------------------------
// Reviews are immutable by design, so the corpus cannot be deleted; the
// disposable test database is rebuilt instead (requires the same Docker setup
// as the tests).
await admin.end();
await app.close();
await closePool();
if (!process.argv.includes('--keep')) {
  console.log('rebuilding disposable test database...');
  const { execFileSync } = await import('node:child_process');
  execFileSync('bash', ['scripts/prepare-test-db.sh'], { stdio: 'inherit' });
}
