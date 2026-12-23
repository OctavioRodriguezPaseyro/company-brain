import { describe, expect, it } from 'vitest';
import { admin } from './helpers.js';

describe('AC-1 migrations apply cleanly to a fresh PostgreSQL database', () => {
  it('records every migration in order', async () => {
    const rows = await admin.query('SELECT name FROM company_brain_migrations ORDER BY id');
    expect(rows.rows.map((r) => r.name)).toEqual([
      '1700000000000_initial',
      '1700000000001_api_tokens',
      '1700000000002_runtime_write_paths',
      '1700000000003_security_reviews',
      '1700000000004_modify_review',
      '1700000000005_search_index',
      '1700000000006_acl_cache',
      '1700000000007_inline_revision_policy',
      '1700000000008_relationships',
      '1700000000009_entity_resolution',
      '1700000000010_agent_auth',
      '1700000000011_agent_conflicts',
      '1700000000012_embeddings',
      '1700000000013_erasure',
      '1700000000014_verification',
      '1700000000015_agent_auth_state',
      '1700000000016_evidence_immutability',
      '1700000000017_alias_resolution_scope',
      '1700000000018_personal_self_approval',
      '1700000000019_service_workspace_scope',
      '1700000000020_policy_correlation',
      '1700000000021_rls_command_split',
    ]);
  });

  it('contains the canonical core tables', async () => {
    const rows = await admin.query(`SELECT tablename FROM pg_tables WHERE schemaname='public'`);
    const names = rows.rows.map((r) => r.tablename);
    for (const table of [
      'organizations', 'users', 'workspaces', 'workspace_members', 'sources', 'source_revisions',
      'entities', 'entity_aliases', 'knowledge_items', 'knowledge_revisions', 'knowledge_claims',
      'knowledge_evidence', 'knowledge_entity_links', 'reviews', 'review_tasks', 'conflicts',
      'idempotency_keys', 'audit_events', 'api_tokens',
    ]) {
      expect(names).toContain(table);
    }
  });

  it('enables and forces RLS on every tenant table', async () => {
    const rows = await admin.query(
      `SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname='public' AND c.relkind='r' AND c.relname <> 'company_brain_migrations'`,
    );
    const failures = rows.rows.filter((r) => !r.relrowsecurity || !r.relforcerowsecurity);
    expect(failures).toEqual([]);
  });
});
