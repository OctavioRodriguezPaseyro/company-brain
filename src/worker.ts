import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { loadConfig } from './config.js';
import { kmsFromEnv, setKms } from './crypto/content.js';
import { closePool, getPool, withActor, type Identity } from './db.js';
import { embeddingProviderFromEnv } from './services/embeddings.js';
import { processNextJob, reapExpiredLeases } from './services/jobs.js';
import { startTelemetry } from './telemetry.js';
import { buildJobHandlers } from './worker-handlers.js';

/**
 * Background worker: claims jobs from PostgreSQL and runs them as a SERVICE
 * identity (never approves, never reviews).
 */
const config = loadConfig();
setKms(kmsFromEnv());
const workerId = `${hostname()}:${process.pid}`;
const workerActorId = process.env.COMPANY_BRAIN_WORKER_ACTOR_ID ?? '00000000-0000-4000-8000-0000000000a1';
const pollMs = Number(process.env.WORKER_POLL_MS ?? 1000);
const reapEveryMs = 30_000;
const handlers = buildJobHandlers({ embeddingProvider: embeddingProviderFromEnv() });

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
const shutdownTelemetry = await startTelemetry();
let lastReap = 0;
console.log(`worker ${workerId} started (org ${config.organizationId})`);
while (!stopping) {
  try {
    // Lease reaping runs on its own clock, even with a continuous backlog.
    if (Date.now() - lastReap > reapEveryMs) {
      lastReap = Date.now();
      await withActor(pool, identity(), (client) => reapExpiredLeases(client, identity()));
    }
    const worked = await withActor(pool, identity(), (client) =>
      processNextJob(client, identity(), workerId, handlers));
    if (!worked) await new Promise((resolve) => setTimeout(resolve, pollMs));
  } catch (error) {
    // A transient database error must not kill the worker.
    console.error('worker iteration failed:', (error as Error).message);
    await new Promise((resolve) => setTimeout(resolve, Math.min(30_000, pollMs * 5)));
  }
}
await closePool();
await shutdownTelemetry();
console.log('worker stopped');
