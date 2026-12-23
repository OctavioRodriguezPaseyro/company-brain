import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import type { FastifyInstance } from 'fastify';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { buildApp } from '../../src/app.js';
import { LocalKms } from '../../src/crypto/kms.js';
import { DeterministicEmbeddingProvider } from '../../src/services/embeddings.js';

function env(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of readFileSync(resolve(process.cwd(), 'tests/.env.test'), 'utf8').split('\n')) {
    if (!line || line.startsWith('#')) continue;
    const i = line.indexOf('=');
    if (i > 0) out[line.slice(0, i)] = line.slice(i + 1);
  }
  return out;
}

const config = env();
let app: FastifyInstance;
let baseURL: string;
let knowledgeId: string;
let taskId: string;

test.beforeAll(async () => {
  app = buildApp(config.DATABASE_URL!, {
    kms: new LocalKms(Buffer.alloc(32, 3)),
    embeddingProvider: new DeterministicEmbeddingProvider(),
  });
  await app.listen({ port: 0, host: '127.0.0.1' });
  const address = app.server.address();
  baseURL = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 3000}`;

  const headers = { authorization: `Bearer ${config.OWNER_TOKEN}`, 'content-type': 'application/json' };
  const source = await fetch(`${baseURL}/v1/sources`, {
    method: 'POST', headers,
    body: JSON.stringify({ workspaceId: config.GLOBAL_WS, title: 'A11y source', content: `Accessibility source ${Date.now()}` }),
  }).then((r) => r.json() as Promise<any>);
  const proposal = await fetch(`${baseURL}/v1/knowledge/proposals`, {
    method: 'POST', headers: { ...headers, 'idempotency-key': crypto.randomUUID() },
    body: JSON.stringify({
      workspaceId: config.GLOBAL_WS, type: 'NOTE', title: 'Accessibility review item', content: 'Reviewable content.',
      evidence: [{ sourceRevisionId: source.sourceRevisionId, locator: { kind: 'text' }, quote: 'Accessibility' }],
    }),
  }).then((r) => r.json() as Promise<any>);
  knowledgeId = proposal.knowledgeId;
  const tasks = await fetch(`${baseURL}/v1/review-tasks`, { headers }).then((r) => r.json() as Promise<any[]>);
  taskId = tasks.find((t) => t.target_id === knowledgeId).review_task_id;
});

test.afterAll(async () => {
  await app.close();
});

async function login(page: import('@playwright/test').Page): Promise<void> {
  await page.goto(`${baseURL}/ui/login`);
  await page.fill('input[name=token]', config.OWNER_TOKEN!);
  await page.click('button[type=submit]');
  await page.waitForURL(`${baseURL}/ui`);
}

async function expectAccessible(page: import('@playwright/test').Page): Promise<void> {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  const summary = results.violations.map((v) => `${v.id}: ${v.help} (${v.nodes.length})`);
  expect(summary).toEqual([]);
}

test('login page is accessible', async ({ page }) => {
  await page.goto(`${baseURL}/ui/login`);
  await expectAccessible(page);
});

for (const [name, path] of [
  ['overview', '/ui'],
  ['search', '/ui/search?q=Accessibility'],
  ['review queue', '/ui/review'],
] as const) {
  test(`${name} page is accessible`, async ({ page }) => {
    await login(page);
    await page.goto(`${baseURL}${path}`);
    await expectAccessible(page);
  });
}

test('review bundle is accessible', async ({ page }) => {
  await login(page);
  await page.goto(`${baseURL}/ui/review/${taskId}`);
  await expectAccessible(page);
});

test('knowledge detail is accessible', async ({ page }) => {
  await login(page);
  await page.goto(`${baseURL}/ui/knowledge/${knowledgeId}`);
  await expectAccessible(page);
});
