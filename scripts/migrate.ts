import migrate from 'node-pg-migrate';
import { resolve } from 'node:path';
import { loadConfig } from '../src/config.js';

const config = loadConfig();
const direction = process.argv[2] === 'down' ? 'down' : 'up';

await migrate({
  databaseUrl: config.migrationDatabaseUrl,
  dir: resolve(process.cwd(), 'migrations'),
  direction,
  migrationsTable: 'company_brain_migrations',
  checkOrder: true,
  logger: { debug: () => {}, info: () => {}, warn: console.warn, error: console.error },
});

console.log(`migrations ${direction}: ok`);
