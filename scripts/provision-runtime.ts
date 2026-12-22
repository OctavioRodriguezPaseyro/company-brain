import pg from 'pg';
import { loadConfig } from '../src/config.js';

/**
 * Infrastructure provisioning for self-hosted deployments: the least-privilege
 * runtime role and its grants. Production provisioning may instead be done by
 * the DBA (docs/design/03 §1); this makes `docker compose up` work out of the box.
 */
const config = loadConfig();
const client = new pg.Client({ connectionString: config.migrationDatabaseUrl });
await client.connect();
try {
  const role = await client.query(`SELECT 1 FROM pg_roles WHERE rolname='app_runtime'`);
  if (role.rowCount === 0) await client.query(`CREATE ROLE app_runtime NOLOGIN`);
  await client.query(`GRANT USAGE ON SCHEMA public TO app_runtime`);
  await client.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO app_runtime`);
  await client.query(`GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO app_runtime`);
  await client.query(`GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO app_runtime`);
} finally {
  await client.end();
}
console.log('runtime role provisioned');
