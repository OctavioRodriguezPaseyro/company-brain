import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import pg from 'pg';
import { loadConfig } from '../src/config.js';
import { tokenHash } from '../src/hash.js';

const config = loadConfig();
const email = process.env.BOOTSTRAP_EMAIL ?? 'owner@company.test';
const displayName = process.env.BOOTSTRAP_NAME ?? 'Organization Owner';
const password = process.env.APP_DB_PASSWORD ?? 'phase0';
const printToken = process.env.BOOTSTRAP_PRINT_TOKEN === '1';
const tokenFile = process.env.BOOTSTRAP_TOKEN_FILE;
const client = new pg.Client({ connectionString: config.migrationDatabaseUrl });

await client.connect();
try {
  await client.query('BEGIN');

  await client.query(
    `INSERT INTO organizations(organization_id, slug, name)
     VALUES ($1,$2,$3) ON CONFLICT (organization_id) DO NOTHING`,
    [config.organizationId, config.organizationSlug, config.organizationName],
  );

  // Least-privilege login role for the application; migrations use a separate role.
  const role = await client.query(`SELECT 1 FROM pg_roles WHERE rolname='app_login'`);
  if (role.rowCount === 0) {
    await client.query(`CREATE ROLE app_login LOGIN PASSWORD ${client.escapeLiteral(password)}`);
  } else {
    await client.query(`ALTER ROLE app_login PASSWORD ${client.escapeLiteral(password)}`);
  }
  await client.query('GRANT app_runtime TO app_login');
  await client.query('GRANT USAGE ON SCHEMA public TO app_login');

  const user = await client.query(
    `INSERT INTO users(organization_id, email, display_name)
     VALUES ($1, lower($2), $3)
     ON CONFLICT (organization_id, lower(email))
     DO UPDATE SET display_name=EXCLUDED.display_name RETURNING user_id`,
    [config.organizationId, email, displayName],
  );
  const userId = String(user.rows[0].user_id);
  await client.query(
    `INSERT INTO organization_members(organization_id, user_id, role)
     VALUES ($1,$2,'OWNER') ON CONFLICT (organization_id, user_id)
     DO UPDATE SET role='OWNER', revoked_at=NULL`,
    [config.organizationId, userId],
  );

  // Idempotent: a restart must not mint another long-lived owner token. Only
  // the hash is stored, so an existing token can never be shown again.
  const live = await client.query(
    `SELECT token_prefix FROM api_tokens
      WHERE organization_id=$1 AND actor_type='USER' AND actor_id=$2
        AND revoked_at IS NULL AND expires_at > now()
      ORDER BY created_at DESC LIMIT 1`,
    [config.organizationId, userId],
  );
  let token: string | null = null;
  if (live.rowCount === 0) {
    token = `cbk_${randomBytes(32).toString('base64url')}`;
    await client.query(
      `INSERT INTO api_tokens(organization_id, actor_type, actor_id, token_prefix, token_hash, scopes, expires_at)
       VALUES ($1,'USER',$2,$3,$4,$5::jsonb,now() + make_interval(days => $6))`,
      [config.organizationId, userId, token.slice(0, 12), tokenHash(token), JSON.stringify(['*']), config.tokenTtlDays],
    );
  }

  await client.query('COMMIT');
  console.log(`organization=${config.organizationId}`);
  console.log(`user_id=${userId}`);
  if (!token) {
    console.log(`owner already has a live token (prefix ${live.rows[0].token_prefix}); bootstrap skipped`);
  } else if (tokenFile) {
    // Keep the secret out of container logs: the operator reads the file.
    writeFileSync(tokenFile, `${token}\n`, { mode: 0o600 });
    console.log(`token_file=${tokenFile}`);
  } else if (printToken) {
    console.log(`TOKEN=${token}`);
    console.log('Store the token securely; it is shown once.');
  } else {
    console.log(`token_prefix=${token.slice(0, 12)} (not displayed; set BOOTSTRAP_PRINT_TOKEN=1 or BOOTSTRAP_TOKEN_FILE on first run)`);
  }
} catch (error) {
  await client.query('ROLLBACK');
  throw error;
} finally {
  await client.end();
}
