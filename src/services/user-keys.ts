import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';

/**
 * Returns the KEK id of a user, creating it on first use.
 * The key itself lives in the KMS; only its id is stored on the user row.
 */
export async function ensureUserKey(client: PoolClient, userId: string): Promise<string> {
  const row = await client.query('SELECT key_id FROM users WHERE user_id=$1', [userId]);
  if (row.rows[0]?.key_id) return String(row.rows[0].key_id);
  // The WHERE key_id IS NULL + RETURNING makes concurrent first writes agree on
  // one key; the loser must use the winner's value, never its own.
  const claimed = await client.query(
    'UPDATE users SET key_id=$1 WHERE user_id=$2 AND key_id IS NULL RETURNING key_id',
    [randomUUID(), userId],
  );
  if (claimed.rows[0]) return String(claimed.rows[0].key_id);
  const current = await client.query('SELECT key_id FROM users WHERE user_id=$1', [userId]);
  return String(current.rows[0].key_id);
}
