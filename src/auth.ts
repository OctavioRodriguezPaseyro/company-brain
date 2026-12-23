import type { Pool, PoolClient } from 'pg';
import type { Identity } from './db.js';
import { fail } from './errors.js';
import { tokenHash } from './hash.js';
import { randomUUID } from 'node:crypto';
import { withSpan } from './telemetry.js';

export function extractBearer(header: string | undefined): string | null {
  if (!header) return null;
  const match = /^Bearer\s+(cbk_[A-Za-z0-9_-]+)$/.exec(header);
  return match?.[1] ?? null;
}

export async function authenticate(pool: Pool, header: string | undefined, expectedOrganizationId?: string): Promise<Identity> {
  const token = extractBearer(header);
  if (!token) fail('UNAUTHENTICATED', 'valid bearer token required');
  const row = await withSpan('auth.verify', {}, async () => {
    const result = await pool.query(
      'SELECT organization_id, actor_type, actor_id, scopes FROM authenticate_token($1)',
      [tokenHash(token)],
    );
    return result.rows[0];
  });
  if (!row) fail('UNAUTHENTICATED', 'invalid or expired token');
  // The organization is a deployment property, not something a client picks:
  // a token from another organization is not a credential for this server.
  if (expectedOrganizationId && String(row.organization_id) !== expectedOrganizationId) {
    fail('UNAUTHENTICATED', 'invalid or expired token');
  }
  return {
    organizationId: String(row.organization_id),
    actorType: row.actor_type,
    actorId: String(row.actor_id),
    scopes: Array.isArray(row.scopes) ? row.scopes.map(String) : [],
    requestId: randomUUID(),
  };
}

/** Ensure the DB row still matches the verified identity before a sensitive operation. */
export async function assertLiveCredential(client: PoolClient, token: string): Promise<void> {
  const result = await client.query(
    'SELECT 1 FROM api_tokens WHERE token_hash=$1 AND revoked_at IS NULL AND expires_at > now()',
    [tokenHash(token)],
  );
  if (result.rowCount === 0) fail('UNAUTHENTICATED', 'credential revoked');
}
