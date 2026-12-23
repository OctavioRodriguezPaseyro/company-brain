import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { OWNER_TOKEN, env, sha256Hex } from './helpers.js';

/**
 * CB-09: SECURITY DEFINER functions that run before any tenant context exists
 * (authenticate_token, write_audit_event) only work if their owner is exempt
 * from RLS. This test proves the dependency with a non-superuser owner, without
 * touching the real functions.
 */
describe('SECURITY DEFINER auth depends on an RLS-exempt owner (CB-09)', () => {
  it('reads api_tokens only when the definer owner can bypass RLS', async () => {
    const suffix = randomUUID().replace(/-/g, '');
    const role = `cb_definer_probe_${suffix}`;
    const schema = `cb_definer_probe_${suffix}`;
    await adminCreate(`CREATE ROLE ${role} NOLOGIN`);
    try {
      await adminCreate(`CREATE SCHEMA ${schema}`);
      await adminCreate(`GRANT CREATE ON SCHEMA ${schema} TO ${role}`);
      await adminCreate(`CREATE FUNCTION ${schema}.lookup(p_hash text) RETURNS TABLE(actor_id uuid)
        AS $$ SELECT t.actor_id FROM api_tokens t WHERE t.token_hash = p_hash $$
        LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public`);
      await adminCreate(`ALTER FUNCTION ${schema}.lookup(text) OWNER TO ${role}`);
      // The owner needs table privileges; RLS still applies because it is not the table owner.
      await adminCreate(`GRANT SELECT ON api_tokens TO ${role}`);
      await adminCreate(`GRANT USAGE ON SCHEMA ${schema} TO app_login`);
      await adminCreate(`GRANT EXECUTE ON FUNCTION ${schema}.lookup(text) TO app_login`);

      // Authentication runs before transaction context exists: no GUCs set.
      expect(await lookup(schema)).toEqual([]);

      await adminCreate(`ALTER ROLE ${role} BYPASSRLS`);
      expect(await lookup(schema)).toHaveLength(1);
    } finally {
      await adminCreate(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      await adminCreate(`DROP OWNED BY ${role}`);
      await adminCreate(`DROP ROLE IF EXISTS ${role}`);
    }
  });
});

async function adminCreate(sql: string): Promise<void> {
  const client = new pg.Client({ connectionString: env.ADMIN_DATABASE_URL });
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}

async function lookup(schema: string): Promise<unknown[]> {
  const client = new pg.Client({ connectionString: env.DATABASE_URL });
  await client.connect();
  try {
    // A fresh session sees the role's current attributes.
    const rows = await client.query(`SELECT actor_id FROM ${schema}.lookup($1)`, [sha256Hex(OWNER_TOKEN)]);
    return rows.rows;
  } finally {
    await client.end();
  }
}
