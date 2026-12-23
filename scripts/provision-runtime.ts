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

  // CB-09: authentication and audit writes run in SECURITY DEFINER functions
  // before any tenant context exists. If their owner is subject to FORCE RLS,
  // login and audit inserts silently fail. See docs/governance/cb09-definer-rls.md.
  const owners = await client.query(
    `SELECT p.proname, r.rolname, r.rolsuper, r.rolbypassrls
       FROM pg_proc p JOIN pg_roles r ON r.oid = p.proowner
      WHERE p.pronamespace = 'public'::regnamespace
        AND p.proname IN ('authenticate_token', 'write_audit_event')`,
  );
  const exposed = owners.rows.filter((row) => !row.rolsuper && !row.rolbypassrls);
  if (exposed.length > 0) {
    console.warn(
      `WARNING: ${exposed.map((row) => `${row.proname} owned by ${row.rolname}`).join(', ')}: `
      + 'the owner is subject to RLS, so authentication or audit inserts may fail. '
      + 'Grant BYPASSRLS to the owner role or use an explicit policy design '
      + '(docs/governance/cb09-definer-rls.md).',
    );
  }
} finally {
  await client.end();
}
console.log('runtime role provisioned');
