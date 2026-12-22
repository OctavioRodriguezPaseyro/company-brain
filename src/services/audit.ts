import type { PoolClient } from 'pg';

export async function listAudit(
  client: PoolClient,
  filters: { action?: string; actorId?: string; limit?: number },
): Promise<unknown[]> {
  const limit = Math.min(Math.max(filters.limit ?? 50, 1), 200);
  const result = await client.query(
    `SELECT seq, event_id, occurred_at, actor_type, actor_id, action, target_type, target_id,
            before_hash, after_hash, request_id, event_hash
       FROM audit_events
      WHERE ($1::text IS NULL OR action=$1)
        AND ($2::uuid IS NULL OR actor_id=$2::uuid)
      ORDER BY seq DESC LIMIT $3`,
    [filters.action ?? null, filters.actorId ?? null, limit],
  );
  return result.rows;
}
