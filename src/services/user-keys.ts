import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';

/**
 * Returns the KEK id of a user, creating it on first use.
 * The key itself lives in the KMS; only its id is stored on the user row.
 */
export async function ensureUserKey(client: PoolClient, userId: string): Promise<string> {
  const row = await client.query('SELECT key_id FROM users WHERE user_id=$1', [userId]);
  if (row.rows[0]?.key_id) return String(row.rows[0].key_id);
  const keyId = randomUUID();
  await client.query('UPDATE users SET key_id=$1 WHERE user_id=$2 AND key_id IS NULL', [keyId, userId]);
  return keyId;
}
