import type { PoolClient } from 'pg';
import type { Identity } from './db.js';
import { fail } from './errors.js';

export interface IdempotentResult<T> {
  value: T;
  replayed: boolean;
}

/**
 * Must be called inside the actor transaction. Same key + same fingerprint
 * replays the stored response; same key + different fingerprint conflicts.
 */
export async function withIdempotency<T>(
  client: PoolClient,
  identity: Identity,
  key: string,
  operation: string,
  fp: string,
  handler: () => Promise<{ value: T; status: number }>,
): Promise<{ value: T; status: number; replayed: boolean }> {
  const inserted = await client.query(
    `INSERT INTO idempotency_keys(organization_id, actor_type, actor_id, idem_key,
        operation, request_fingerprint, status, expires_at)
     VALUES ($1,$2,$3,$4,$5,$6,'IN_PROGRESS',now()+interval '7 days')
     ON CONFLICT DO NOTHING RETURNING idem_key`,
    [identity.organizationId, identity.actorType, identity.actorId, key, operation, fp],
  );
  if (inserted.rowCount === 0) {
    const existing = await client.query(
      `SELECT request_fingerprint, response_json, response_status, status
         FROM idempotency_keys
        WHERE organization_id=$1 AND actor_type=$2 AND actor_id=$3 AND idem_key=$4`,
      [identity.organizationId, identity.actorType, identity.actorId, key],
    );
    const row = existing.rows[0];
    if (!row) fail('INTERNAL_ERROR', 'idempotency record missing');
    if (row.request_fingerprint !== fp) fail('IDEMPOTENCY_CONFLICT', 'idempotency key reused with different payload');
    if (row.status === 'COMPLETED') {
      return { value: row.response_json as T, status: Number(row.response_status), replayed: true };
    }
    fail('CONFLICT', 'idempotent operation already in progress');
  }
  const result = await handler();
  await client.query(
    `UPDATE idempotency_keys SET status='COMPLETED', response_json=$1::jsonb, response_status=$2
      WHERE organization_id=$3 AND actor_type=$4 AND actor_id=$5 AND idem_key=$6`,
    [JSON.stringify(result.value), result.status, identity.organizationId, identity.actorType, identity.actorId, key],
  );
  return { ...result, replayed: false };
}
