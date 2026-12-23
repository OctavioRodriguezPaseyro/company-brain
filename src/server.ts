import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { kmsFromEnv } from './crypto/content.js';
import { closePool } from './db.js';
import { startTelemetry } from './telemetry.js';

const config = loadConfig();
const app = buildApp(config.databaseUrl, { kms: kmsFromEnv(), organizationId: config.organizationId });
const shutdownTelemetry = await startTelemetry();

async function main(): Promise<void> {
  await app.listen({ port: config.port, host: '0.0.0.0' });
  app.log.info({ port: config.port }, 'company-brain phase 1 listening');
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, async () => {
    await app.close();
    await closePool();
    await shutdownTelemetry();
    process.exit(0);
  });
}

main().catch(async (error) => {
  console.error(error);
  await closePool();
  process.exit(1);
});
