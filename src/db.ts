import pg from 'pg';
import type { Pool, PoolClient } from 'pg';
import type { ActorType } from './types.js';
import { fail } from './errors.js';
import { withSpan } from './telemetry.js';

export interface Identity {
  organizationId: string;
  actorType: ActorType;
  actorId: string;
  workspaceId?: string | null;
  scopes: string[];
  requestId: string;
}

let pool: Pool | null = null;

export function getPool(databaseUrl: string): Pool {
  if (!pool) {
    pool = new pg.Pool({
      connectionString: databaseUrl,
      max: 10,
      idleTimeoutMillis: 30000,
      application_name: 'company-brain-phase1',
    });
  }
  return pool;
}

export async function closePool(): Promise<void> {
  if (pool) await pool.end();
  pool = null;
}

/** All tenant work runs in a transaction with transaction-scoped identity. */
export async function withActor<T>(pool: Pool, identity: Identity, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  return withSpan('db.transaction', { 'app.actor_type': identity.actorType }, () => withActorSpan(pool, identity, fn));
}

async function withActorSpan<T>(pool: Pool, identity: Identity, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `SELECT set_config('app.organization_id', $1, true),
              set_config('app.actor_type', $2, true),
              set_config('app.actor_id', $3, true),
              set_config('app.workspace_id', $4, true),
              set_config('app.request_id', $5, true)`,
      [identity.organizationId, identity.actorType, identity.actorId, identity.workspaceId ?? '', identity.requestId],
    );
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Request-scoped ACL cache (migration 006): computing the readable workspace
 * set once is worth its fixed cost only before queries that scan many rows.
 */
export async function primeAclCache(client: PoolClient | Pool): Promise<void> {
  await client.query(
    `SELECT set_config('app.readable_workspaces', coalesce((
       SELECT string_agg(w.workspace_id::text, ',') FROM workspaces w
        WHERE can_read_workspace(w.workspace_id)
     ), ''), true)`,
  );
}

/**
 * Reserved for the post-MVP OAuth scope contract (08 §2.2, ADR-010). The MVP
 * authorizes through has_permission(); token scopes are informational metadata
 * today. See docs/governance/cb18-token-scopes.md.
 */
export function hasScope(identity: Identity, scope: string): boolean {
  return identity.scopes.includes(scope) || identity.scopes.includes('*');
}

export function requireScope(identity: Identity, scope: string): void {
  if (!hasScope(identity, scope)) fail('FORBIDDEN', `missing scope ${scope}`);
}
