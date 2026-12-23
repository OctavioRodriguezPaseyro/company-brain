import type { PoolClient } from 'pg';
import type { Identity } from '../db.js';
import { fail } from '../errors.js';
import { writeAuditEvent } from './audit.js';

/** Tool-call concurrency per agent (08 §8.1); per process in this MVP. */
const MAX_IN_FLIGHT = 4;
const inFlight = new Map<string, number>();

export async function withAgentConcurrency<T>(identity: Identity, fn: () => Promise<T>): Promise<T> {
  const current = inFlight.get(identity.actorId) ?? 0;
  if (current >= MAX_IN_FLIGHT) {
    fail('RATE_LIMITED', 'too many concurrent tool calls', { retryAfterMs: 1000 });
  }
  inFlight.set(identity.actorId, current + 1);
  try {
    return await fn();
  } finally {
    inFlight.set(identity.actorId, (inFlight.get(identity.actorId) ?? 1) - 1);
  }
}

/** Kill switches act before authorization and before any side effect (08 §8.2). */
export async function assertAgentMayRun(client: PoolClient, identity: Identity): Promise<void> {
  const org = await client.query(
    `SELECT coalesce((settings->'killSwitch'->>'enabled')::boolean, false) AS killed
       FROM organizations WHERE organization_id=$1`,
    [identity.organizationId],
  );
  if (org.rows[0]?.killed) fail('ORG_KILL_SWITCH', 'organization kill switch is active');
  if (identity.actorType === 'AGENT') {
    const agent = await client.query(`SELECT status FROM agents WHERE agent_id=$1`, [identity.actorId]);
    if (!agent.rows[0] || agent.rows[0].status !== 'ACTIVE') {
      fail('AGENT_SUSPENDED', 'agent is suspended or revoked');
    }
  }
}

/**
 * Reserves one request (per minute) and token/cost units (per day) atomically.
 * A later failure rolls the whole transaction back, which is the compensating
 * record: no tool executes without a reserved unit (08 §8.2).
 */
export async function reserveToolCall(
  client: PoolClient,
  identity: Identity,
  usage: { tokens?: number; costUsd?: number } = {},
): Promise<void> {
  if (identity.actorType !== 'AGENT') return;
  const agent = await client.query(
    `SELECT request_limit_per_min, token_limit_per_day, cost_limit_usd_day FROM agents WHERE agent_id=$1`,
    [identity.actorId],
  );
  const limits = agent.rows[0];
  if (!limits) fail('AGENT_SUSPENDED', 'agent is not registered');

  const minute = await client.query(
    `INSERT INTO usage_counters(organization_id, agent_id, window_start, requests)
     VALUES ($1,$2,date_trunc('minute', now()), 1)
     ON CONFLICT (agent_id, window_start)
     DO UPDATE SET requests = usage_counters.requests + 1
     RETURNING requests`,
    [identity.organizationId, identity.actorId],
  );
  if (Number(minute.rows[0].requests) > Number(limits.request_limit_per_min)) {
    fail('RATE_LIMITED', 'request rate limit exceeded', { retryAfterMs: 60_000 });
  }

  const day = await client.query(
    `INSERT INTO usage_counters(organization_id, agent_id, window_start, tokens, cost_usd)
     VALUES ($1,$2,date_trunc('day', now()), $3, $4)
     ON CONFLICT (agent_id, window_start)
     DO UPDATE SET tokens = usage_counters.tokens + EXCLUDED.tokens,
                   cost_usd = usage_counters.cost_usd + EXCLUDED.cost_usd
     RETURNING tokens, cost_usd`,
    [identity.organizationId, identity.actorId, usage.tokens ?? 0, usage.costUsd ?? 0],
  );
  const tokensLeft = Number(limits.token_limit_per_day) - Number(day.rows[0].tokens);
  const costLeft = Number(limits.cost_limit_usd_day) - Number(day.rows[0].cost_usd);
  if (tokensLeft < 0 || costLeft < 0) {
    await writeAuditEvent(client, identity, {
      action: 'agent.quota_exceeded', targetType: 'AGENT', targetId: identity.actorId,
      metadata: { tokensLeft, costLeft },
    });
    fail('QUOTA_EXCEEDED', 'daily token or cost budget exhausted');
  }
}

/**
 * Five identical argument fingerprints in 60 s open the circuit (08 §8.3).
 * Returns true when tripped. The caller must report the error to the client
 * WITHOUT rolling back, so the `agent.circuit_open` audit event is committed.
 */
export async function assertNoLoop(
  client: PoolClient,
  identity: Identity,
  toolName: string,
  argFingerprint: string,
): Promise<boolean> {
  const recent = await client.query(
    `SELECT count(*)::int AS n FROM audit_events
      WHERE organization_id=$1 AND actor_id=$2 AND action=$3
        AND metadata->>'fingerprint'=$4 AND occurred_at > now() - interval '60 seconds'`,
    [identity.organizationId, identity.actorId, `tool.${toolName}`, argFingerprint],
  );
  if (recent.rows[0].n < 5) return false;
  await writeAuditEvent(client, identity, {
    action: 'agent.circuit_open', targetType: 'AGENT', targetId: identity.actorId,
    metadata: { tool: toolName, fingerprint: argFingerprint },
  });
  return true;
}
