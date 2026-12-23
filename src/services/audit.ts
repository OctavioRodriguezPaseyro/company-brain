import type { PoolClient } from 'pg';
import type { Identity } from '../db.js';

export interface AuditEventInput {
  action: string;
  targetType: string;
  targetId?: string;
  beforeHash?: string | null;
  afterHash?: string | null;
  metadata?: Record<string, unknown>;
}

/**
 * Appends one hash-chained audit event for the current state change.
 * The chain itself is computed by the database trigger.
 */
export async function writeAuditEvent(
  client: PoolClient,
  identity: Identity,
  event: AuditEventInput,
): Promise<void> {
  await client.query(
    `INSERT INTO audit_events(organization_id, actor_type, actor_id, action, target_type,
        target_id, before_hash, after_hash, metadata, request_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10)`,
    [identity.organizationId, identity.actorType, identity.actorId, event.action, event.targetType,
     event.targetId, event.beforeHash ?? null, event.afterHash ?? null,
     JSON.stringify(event.metadata ?? {}), identity.requestId],
  );
}

/**
 * Checks hash-chain continuity over every event the caller may read.
 * A broken link means an event was altered or removed outside the triggers.
 */
export async function verifyAuditChain(client: PoolClient): Promise<{ events: number; brokenLinks: number }> {
  const result = await client.query(
    `SELECT count(*)::int AS events,
            count(*) FILTER (WHERE rn > 1 AND prev_hash IS DISTINCT FROM last_hash)::int AS broken
       FROM (
         SELECT prev_hash,
                lag(event_hash) OVER (ORDER BY seq) AS last_hash,
                row_number() OVER (ORDER BY seq) AS rn
           FROM audit_events
       ) links`,
  );
  return { events: Number(result.rows[0].events), brokenLinks: Number(result.rows[0].broken) };
}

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
