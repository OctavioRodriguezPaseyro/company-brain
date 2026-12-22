import { describe, expect, it } from 'vitest';
import { GLOBAL_WS, OWNER_TOKEN, PROJECT_WS, admin, api, createEntity, unique } from './helpers.js';

describe('AC-9 deterministic entity resolution', () => {
  it('resolves a unique alias to exactly one entity', async () => {
    const entity = await createEntity(OWNER_TOKEN, GLOBAL_WS);
    const res = await api('POST', '/v1/entities/resolve', OWNER_TOKEN, { alias: entity.alias });
    expect(res.status).toBe(200);
    expect(res.body.resolution).toBe(`RESOLVED:${entity.entityId}`);
  });

  it('reports an unknown alias as unresolved without creating candidates', async () => {
    const alias = unique('Nobody');
    const res = await api('POST', '/v1/entities/resolve', OWNER_TOKEN, { alias });
    expect(res.body.resolution).toBe('UNRESOLVED');
    const candidates = await admin.query(
      `SELECT count(*)::int AS n FROM entity_resolution_candidates WHERE raw_alias=$1`,
      [alias],
    );
    expect(candidates.rows[0].n).toBe(0);
  });

  it('never merges ambiguous aliases and records candidates', async () => {
    const alias = unique('Shared Alias');
    const inGlobal = await createEntity(OWNER_TOKEN, GLOBAL_WS, alias);
    const inProject = await createEntity(OWNER_TOKEN, PROJECT_WS, alias);

    const ambiguous = await api('POST', '/v1/entities/resolve', OWNER_TOKEN, { alias });
    expect(ambiguous.body.resolution).toBe('AMBIGUOUS');

    const scoped = await api('POST', '/v1/entities/resolve', OWNER_TOKEN, { alias, workspaceId: PROJECT_WS });
    expect(scoped.body.resolution).toBe(`RESOLVED:${inProject.entityId}`);

    const entities = await admin.query(
      `SELECT entity_id, status, merged_into_id FROM entities WHERE entity_id = ANY($1::uuid[]) ORDER BY entity_id`,
      [[inGlobal.entityId, inProject.entityId]],
    );
    expect(entities.rows).toHaveLength(2);
    for (const row of entities.rows) {
      expect(row.status).toBe('ACTIVE');
      expect(row.merged_into_id).toBeNull();
    }
    const candidates = await admin.query(
      `SELECT candidate_entity_id FROM entity_resolution_candidates WHERE raw_alias=$1 AND status='OPEN'`,
      [alias],
    );
    expect(new Set(candidates.rows.map((r) => r.candidate_entity_id))).toEqual(
      new Set([inGlobal.entityId, inProject.entityId]),
    );
  });
});
