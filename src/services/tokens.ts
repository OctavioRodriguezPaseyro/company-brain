import { randomBytes, randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { Identity } from '../db.js';
import { fail } from '../errors.js';
import { tokenHash } from '../hash.js';

export interface IssuedToken {
  tokenId: string;
  token: string;
  tokenPrefix: string;
  expiresAt: string;
}

/**
 * Issues a credential for the calling actor. Scopes are inherited from the
 * verified caller -- a token can never mint a broader credential than itself.
 * The plaintext token is returned once and only its hash is stored.
 */
export async function issueToken(client: PoolClient, identity: Identity, ttlDays: number): Promise<IssuedToken> {
  // Agents hold their own credential table; letting them mint long-lived API
  // tokens would make suspension and revocation ineffective (audit CB-02).
  if (identity.actorType !== 'USER') fail('FORBIDDEN', 'only human users may mint API tokens');
  const token = `cbk_${randomBytes(32).toString('base64url')}`;
  const tokenId = randomUUID();
  const prefix = token.slice(0, 12);
  const result = await client.query(
    `INSERT INTO api_tokens(token_id, organization_id, actor_type, actor_id, token_prefix, token_hash, scopes, expires_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb, now() + make_interval(days => $8))
     RETURNING expires_at`,
    [tokenId, identity.organizationId, identity.actorType, identity.actorId, prefix, tokenHash(token),
      JSON.stringify(identity.scopes), ttlDays],
  );
  return { tokenId, token, tokenPrefix: prefix, expiresAt: new Date(result.rows[0].expires_at).toISOString() };
}

export async function listTokens(client: PoolClient): Promise<unknown[]> {
  const result = await client.query(
    `SELECT token_id, actor_type, token_prefix, scopes, expires_at, revoked_at, last_used_at, created_at
       FROM api_tokens ORDER BY created_at DESC`,
  );
  return result.rows;
}

/** Revokes one of the caller's own tokens. RLS also enforces ownership. */
export async function revokeToken(client: PoolClient, identity: Identity, tokenId: string): Promise<{ tokenId: string; revoked: true }> {
  const result = await client.query(
    `UPDATE api_tokens SET revoked_at = now()
      WHERE token_id=$1 AND organization_id=$2 AND actor_type=$3 AND actor_id=$4
        AND revoked_at IS NULL`,
    [tokenId, identity.organizationId, identity.actorType, identity.actorId],
  );
  if (result.rowCount === 0) fail('NOT_FOUND', 'token not found or already revoked');
  return { tokenId, revoked: true };
}
