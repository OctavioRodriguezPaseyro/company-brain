import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { loadConfig } from './config.js';
import { kmsFromEnv, setKms } from './crypto/content.js';
import { closePool, getPool, withActor, type Identity } from './db.js';
import { processSource } from './ingestion/pipeline.js';
import { scanContent, shouldQuarantine } from './ingestion/scan.js';
import { ingestSourceRevision } from './services/ingestion.js';
import { verifyRevision } from './services/verification.js';
import { processNextJob, reapExpiredLeases, type JobHandlers } from './services/jobs.js';

/**
 * Background worker: claims jobs from PostgreSQL and runs them as a SERVICE
 * identity (never approves, never reviews). Handlers are registered here.
 */
const config = loadConfig();
setKms(kmsFromEnv());
const workerId = `${hostname()}:${process.pid}`;
const workerActorId = process.env.COMPANY_BRAIN_WORKER_ACTOR_ID ?? '00000000-0000-4000-8000-0000000000a1';
const pollMs = Number(process.env.WORKER_POLL_MS ?? 1000);
const reapEveryMs = 30_000;

const handlers: JobHandlers = new Map();
handlers.set('ingest_source_revision', async (client, identity, job) => {
  const payload = job.payload as {
    sourceId?: unknown; content?: unknown; mimeType?: unknown;
    extractedText?: unknown; validAtSource?: unknown;
  };
  if (typeof payload.sourceId !== 'string' || typeof payload.content !== 'string') {
    throw new Error('invalid job payload: sourceId and content are required');
  }
  const extractedText = typeof payload.extractedText === 'string' ? payload.extractedText : undefined;
  // Signals are metadata only; they never grant or remove access (06 §9).
  const signals = extractedText ? scanContent(extractedText) : [];
  await ingestSourceRevision(client, identity, {
    sourceId: payload.sourceId,
    rawBytes: Buffer.from(payload.content, 'base64'),
    mimeType: typeof payload.mimeType === 'string' ? payload.mimeType : 'text/plain',
    extractedText,
    validAtSource: typeof payload.validAtSource === 'string' ? payload.validAtSource : null,
    metadata: signals.length
      ? { suspiciousSignals: signals, quarantineRecommended: shouldQuarantine(signals) }
      : {},
  });
});

handlers.set('process_source', async (client, identity, job) => {
  await processSource(client, identity, job.payload as unknown as Parameters<typeof processSource>[2]);
});
handlers.set('verify_revision', async (client, identity, job) => {
  const revisionId = (job.payload as { revisionId?: unknown }).revisionId;
  if (typeof revisionId !== 'string') throw new Error('invalid job payload: revisionId required');
  await verifyRevision(client, identity, revisionId);
});

const identity = (): Identity => ({
  organizationId: config.organizationId,
  actorType: 'SERVICE',
  actorId: workerActorId,
  scopes: [],
  requestId: randomUUID(),
});

let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => { stopping = true; });
}

const pool = getPool(config.databaseUrl);
let lastReap = 0;
console.log(`worker ${workerId} started (org ${config.organizationId})`);
while (!stopping) {
  const worked = await withActor(pool, identity(), async (client) => {
    if (await processNextJob(client, identity(), workerId, handlers)) return true;
    if (Date.now() - lastReap > reapEveryMs) {
      lastReap = Date.now();
      await reapExpiredLeases(client, identity());
    }
    return false;
  });
  if (!worked) await new Promise((resolve) => setTimeout(resolve, pollMs));
}
await closePool();
console.log('worker stopped');
