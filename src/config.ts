export interface Config {
  databaseUrl: string;
  migrationDatabaseUrl: string;
  organizationId: string;
  organizationSlug: string;
  organizationName: string;
  port: number;
  tokenTtlDays: number;
  requestTimeoutMs: number;
}

const UUID_V7_LIKE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  // Mandatory: a generated id would silently put every process (API, worker,
  // bootstrap) in a different organization (CB-22).
  const orgId = requireEnv(env, 'COMPANY_BRAIN_ORG_ID');
  if (!UUID_V7_LIKE.test(orgId)) throw new Error('COMPANY_BRAIN_ORG_ID must be a UUID');
  return {
    databaseUrl: requireEnv(env, 'DATABASE_URL'),
    migrationDatabaseUrl: env.MIGRATION_DATABASE_URL ?? requireEnv(env, 'DATABASE_URL'),
    organizationId: orgId,
    organizationSlug: env.COMPANY_BRAIN_ORG_SLUG ?? 'company',
    organizationName: env.COMPANY_BRAIN_ORG_NAME ?? 'Company',
    port: Number(env.PORT ?? 3000),
    tokenTtlDays: Number(env.TOKEN_TTL_DAYS ?? 30),
    requestTimeoutMs: Number(env.REQUEST_TIMEOUT_MS ?? 10000),
  };
}

function requireEnv(env: NodeJS.ProcessEnv, key: string): string {
  const value = env[key];
  if (!value) throw new Error(`missing required environment variable ${key}`);
  return value;
}
