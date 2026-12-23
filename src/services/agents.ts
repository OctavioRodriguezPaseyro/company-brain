import { randomBytes, randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { Identity } from '../db.js';
import { fail } from '../errors.js';
import { tokenHash } from '../hash.js';
import { writeAuditEvent } from './audit.js';

/** Permissions an agent can never hold (04 §11, 08 §2.2). */
export const FORBIDDEN_AGENT_PERMISSIONS = [
  'approve', 'quarantine', 'release', 'revoke', 'erase', 'delete', 'audit', 'manage_policy',
] as const;
const KNOWN_PERMISSIONS = ['read', 'search', 'create', 'propose', 'review', 'export'];

export interface AgentInput {
  name: string;
  workspaceId?: string | null;
  permissions: string[];
  requestLimitPerMin?: number;
  tokenLimitPerDay?: number;
  costLimitUsdDay?: number;
}

export async function createAgent(
  client: PoolClient,
  identity: Identity,
  input: AgentInput,
): Promise<{ agentId: string }> {
  if (identity.actorType !== 'USER') fail('FORBIDDEN', 'only human users may register agents');
  const forbidden = input.permissions.filter((p) => (FORBIDDEN_AGENT_PERMISSIONS as readonly string[]).includes(p));
  if (forbidden.length > 0) {
    fail('VALIDATION_ERROR', 'forbidden agent permissions', {
      fieldErrors: forbidden.map((p) => ({ field: 'permissions', code: `forbidden_scope:${p}` })),
    });
  }
  const unknown = input.permissions.filter((p) => !KNOWN_PERMISSIONS.includes(p));
  if (unknown.length > 0 || input.permissions.length === 0) {
    fail('VALIDATION_ERROR', 'unknown agent permissions', {
      fieldErrors: unknown.map((p) => ({ field: 'permissions', code: `unknown_scope:${p}` })),
    });
  }
  const mayManage = await client.query(`SELECT has_permission('revoke', $1) AS allowed`, [input.workspaceId ?? null]);
  if (!mayManage.rows[0]?.allowed) fail('FORBIDDEN', 'agent management requires an administrator role');

  const agentId = randomUUID();
  await client.query(
    `INSERT INTO agents(agent_id, organization_id, name, owner_user_id, default_workspace_id,
        request_limit_per_min, token_limit_per_day, cost_limit_usd_day)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [agentId, identity.organizationId, input.name, identity.actorId, input.workspaceId ?? null,
     input.requestLimitPerMin ?? 120, input.tokenLimitPerDay ?? 200_000, input.costLimitUsdDay ?? 5],
  );
  await client.query(
    `INSERT INTO access_grants(organization_id, agent_id, workspace_id, permissions, granted_by)
     VALUES ($1,$2,$3,$4::jsonb,$5)`,
    [identity.organizationId, agentId, input.workspaceId ?? null, JSON.stringify(input.permissions), identity.actorId],
  );
  await writeAuditEvent(client, identity, {
    action: 'agent.created', targetType: 'AGENT', targetId: agentId,
    metadata: { permissions: input.permissions },
  });
  return { agentId };
}

export async function listAgents(client: PoolClient): Promise<unknown[]> {
  const result = await client.query(
    `SELECT agent_id, name, status, owner_user_id, default_workspace_id,
            request_limit_per_min, token_limit_per_day, cost_limit_usd_day, created_at, revoked_at
       FROM agents ORDER BY name`,
  );
  return result.rows;
}

export interface IssuedCredential {
  credentialId: string;
  token: string;
  tokenPrefix: string;
  scopes: string[];
  expiresAt: string;
}

/**
 * Issues one opaque agent credential. The plaintext is returned once; only the
 * SHA-256 hash and a display prefix are stored.
 */
/**
 * Credentials are managed by humans only: the agent itself can never mint or
 * revoke its own credentials (audit CB-02).
 */
async function assertMayManageAgent(client: PoolClient, identity: Identity, agentId: string): Promise<void> {
  if (identity.actorType !== 'USER') fail('FORBIDDEN', 'only human users may manage agent credentials');
  const allowed = await client.query(
    `SELECT (EXISTS (SELECT 1 FROM agents WHERE agent_id=$1 AND owner_user_id=$2)
             OR has_permission('revoke', NULL)) AS allowed`,
    [agentId, identity.actorId],
  );
  if (!allowed.rows[0]?.allowed) fail('FORBIDDEN', 'agent management requires the owner or an administrator');
}

export async function issueAgentCredential(
  client: PoolClient,
  identity: Identity,
  agentId: string,
  ttlDays: number,
): Promise<IssuedCredential> {
  await assertMayManageAgent(client, identity, agentId);
  const agent = await client.query(`SELECT agent_id, status FROM agents WHERE agent_id=$1`, [agentId]);
  if (!agent.rows[0]) fail('NOT_FOUND', 'agent not found');
  if (agent.rows[0].status !== 'ACTIVE') fail('CONFLICT', 'agent is not active');

  // The 24h overlap window (03 §5) is checked here with a clear error; the
  // database trigger remains as defense in depth.
  const overlap = await client.query(
    `SELECT count(*)::int AS n FROM agent_credentials
      WHERE agent_id=$1 AND revoked_at IS NULL AND expires_at > now()
        AND created_at < now() - interval '24 hours'`,
    [agentId],
  );
  if (overlap.rows[0].n > 0) {
    fail('CONFLICT', 'an active credential older than 24h exists; revoke it before issuing a replacement');
  }

  const grants = await client.query(
    `SELECT DISTINCT jsonb_array_elements_text(permissions) AS permission
       FROM access_grants
      WHERE agent_id=$1 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())`,
    [agentId],
  );
  const scopes = grants.rows.map((row) => String(row.permission));
  if (scopes.length === 0) fail('CONFLICT', 'agent has no active grants');

  const token = `cbk_${randomBytes(32).toString('base64url')}`;
  const credentialId = randomUUID();
  const inserted = await client.query(
    `INSERT INTO agent_credentials(credential_id, organization_id, agent_id, token_prefix, token_hash,
        key_id, scopes, expires_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb, now() + make_interval(days => $8))
     RETURNING expires_at`,
    [credentialId, identity.organizationId, agentId, token.slice(0, 12), tokenHash(token),
     randomUUID(), JSON.stringify(scopes), ttlDays],
  );
  await writeAuditEvent(client, identity, {
    action: 'agent.credential_issued', targetType: 'AGENT', targetId: agentId,
    metadata: { credentialId, scopes },
  });
  return {
    credentialId,
    token,
    tokenPrefix: token.slice(0, 12),
    scopes,
    expiresAt: new Date(inserted.rows[0].expires_at).toISOString(),
  };
}

export async function revokeAgentCredential(
  client: PoolClient,
  identity: Identity,
  agentId: string,
  credentialId: string,
): Promise<{ credentialId: string; revoked: true }> {
  await assertMayManageAgent(client, identity, agentId);
  const result = await client.query(
    `UPDATE agent_credentials SET revoked_at=now()
      WHERE credential_id=$1 AND agent_id=$2 AND organization_id=$3 AND revoked_at IS NULL`,
    [credentialId, agentId, identity.organizationId],
  );
  if (result.rowCount === 0) fail('NOT_FOUND', 'credential not found or already revoked');
  await writeAuditEvent(client, identity, {
    action: 'agent.credential_revoked', targetType: 'AGENT', targetId: agentId,
    metadata: { credentialId },
  });
  return { credentialId, revoked: true };
}

/** What an agent can do right now: grants, scopes and live credential prefixes (never hashes). */
export async function effectiveAccess(client: PoolClient, agentId: string): Promise<unknown> {
  const agent = await client.query(
    `SELECT agent_id, name, status, owner_user_id, default_workspace_id,
            request_limit_per_min, token_limit_per_day, cost_limit_usd_day
       FROM agents WHERE agent_id=$1`,
    [agentId],
  );
  if (!agent.rows[0]) fail('NOT_FOUND', 'agent not found');
  const grants = await client.query(
    `SELECT grant_id, workspace_id, permissions, expires_at, revoked_at
       FROM access_grants WHERE agent_id=$1 ORDER BY created_at`,
    [agentId],
  );
  const credentials = await client.query(
    `SELECT credential_id, token_prefix, scopes, expires_at, revoked_at, last_used_at, created_at
       FROM agent_credentials WHERE agent_id=$1 ORDER BY created_at DESC`,
    [agentId],
  );
  const permissions = new Set<string>();
  for (const grant of grants.rows) {
    if (grant.revoked_at || (grant.expires_at && new Date(grant.expires_at) < new Date())) continue;
    for (const permission of grant.permissions as string[]) permissions.add(permission);
  }
  return {
    ...agent.rows[0],
    permissions: [...permissions],
    grants: grants.rows,
    credentials: credentials.rows,
  };
}
