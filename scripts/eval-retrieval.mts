/**
 * Retrieval evaluation on the synthetic golden set: lexical vs exact semantic.
 *
 * Usage: bash scripts/prepare-test-db.sh && npm run eval
 * The semantic column uses the deterministic provider, which is NOT semantic;
 * it exists to compare pipeline stages, never to claim model quality.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { buildApp } from '../src/app.js';
import { LocalKms } from '../src/crypto/kms.js';
import { mean, scoreQueries } from '../src/evaluation/metrics.js';
import { closePool } from '../src/db.js';
import { DeterministicEmbeddingProvider } from '../src/services/embeddings.js';
import { GOLDEN_SET } from '../tests/support/golden-set.js';

function loadEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const line of readFileSync(resolve(process.cwd(), 'tests/.env.test'), 'utf8').split('\n')) {
    if (!line || line.startsWith('#')) continue;
    const i = line.indexOf('=');
    if (i > 0) env[line.slice(0, i)] = line.slice(i + 1);
  }
  return env;
}

const env = loadEnv();
process.env.LOG_LEVEL ??= 'silent';
const app = buildApp(env.DATABASE_URL!, {
  embeddingProvider: new DeterministicEmbeddingProvider(),
  kms: new LocalKms(Buffer.alloc(32, 3)),
});
const owner = env.OWNER_TOKEN!;
const reviewer = env.REVIEWER_TOKEN!;

async function call(method: 'GET' | 'POST', url: string, payload?: unknown, token = owner, headers: Record<string, string> = {}): Promise<any> {
  const res = await app.inject({ method, url, headers: { authorization: `Bearer ${token}`, ...headers }, payload: payload as never });
  const body = res.json();
  if (res.statusCode >= 400) throw new Error(`${method} ${url} -> ${res.statusCode} ${JSON.stringify(body)}`);
  return body;
}

// Seed once per case: re-runs reuse the approved, embedded document.
const relevant = new Map<string, string>();
for (const testCase of GOLDEN_SET) {
  const existing = await call('GET', `/v1/knowledge?query=${encodeURIComponent(testCase.title)}&limit=100`);
  const found = existing.results.find((r: any) => r.title === testCase.title);
  if (found) {
    relevant.set(testCase.id, found.knowledge_id);
    continue;
  }
  const source = await call('POST', '/v1/sources', {
    workspaceId: env.GLOBAL_WS, title: `${testCase.title} source`, content: testCase.content,
  });
  const proposal = await call('POST', '/v1/knowledge/proposals', {
    workspaceId: env.GLOBAL_WS, type: 'NOTE', title: testCase.title, content: testCase.content,
    evidence: [{ sourceRevisionId: source.sourceRevisionId, locator: { kind: 'text' }, quote: testCase.content.slice(0, 20) }],
  }, owner, { 'idempotency-key': randomUUID() });
  const tasks = await call('GET', '/v1/review-tasks', undefined, reviewer);
  const task = tasks.find((t: any) => t.target_id === proposal.knowledgeId);
  await call('POST', `/v1/review-tasks/${task.review_task_id}/approve`, { expectedCurrentRevisionId: null }, reviewer);
  await call('POST', `/v1/knowledge/${proposal.knowledgeId}/embed`);
  relevant.set(testCase.id, proposal.knowledgeId);
}

const cases = GOLDEN_SET.map((testCase) => ({
  query: testCase.query, language: testCase.language, relevant: new Set([relevant.get(testCase.id)!]),
}));

const lexical = await scoreQueries(cases, async (query) => {
  const res = await call('GET', `/v1/knowledge?query=${encodeURIComponent(query)}&limit=10`);
  return res.results.map((r: any) => r.knowledge_id);
});
const semantic = await scoreQueries(cases, async (query) => {
  const res = await call('POST', '/v1/knowledge/semantic-search', { query, limit: 10 });
  return res.results.map((r: any) => r.knowledge_id);
});

const fmt = (n: number) => n.toFixed(2);
console.log('\nquery'.padEnd(52), 'lang', '  lexical R/M/N'.padEnd(24), 'semantic R/M/N');
for (let i = 0; i < cases.length; i++) {
  const l = lexical[i]!;
  const s = semantic[i]!;
  console.log(
    cases[i]!.query.slice(0, 50).padEnd(52), cases[i]!.language.padEnd(4),
    `  ${fmt(l.recall)}/${fmt(l.mrr)}/${fmt(l.ndcg)}`.padEnd(24),
    `${fmt(s.recall)}/${fmt(s.mrr)}/${fmt(s.ndcg)}`,
  );
}
console.log('\nMEAN'.padEnd(58), 'lexical'.padEnd(24), 'semantic');
console.log(
  `recall ${fmt(mean(lexical.map((x) => x.recall)))}  mrr ${fmt(mean(lexical.map((x) => x.mrr)))}  ndcg ${fmt(mean(lexical.map((x) => x.ndcg)))}`.padEnd(82),
  `recall ${fmt(mean(semantic.map((x) => x.recall)))}  mrr ${fmt(mean(semantic.map((x) => x.mrr)))}  ndcg ${fmt(mean(semantic.map((x) => x.ndcg)))}`,
);
console.log('\nSynthetic golden set: compares stages only. The semantic provider is deterministic, not a model. Do not quote these numbers as quality.\n');

await app.close();
await closePool();
