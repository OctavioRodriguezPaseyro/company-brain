import { describe, expect, it } from 'vitest';
import {
  GLOBAL_WS, MEMBER_TOKEN, OWNER_TOKEN, PERSONAL_WS, REVIEWER_TOKEN, admin, api, createEntity, unique,
} from './helpers.js';

describe('entity resolution stage (Phase 2 S7, 02 §5.5)', () => {
  it('canonicalizes aliases: case, surrounding and internal whitespace', async () => {
    const alias = unique('Maria Silva');
    const entity = await createEntity(OWNER_TOKEN, GLOBAL_WS, alias.toUpperCase());
    const messy = `  ${alias.toUpperCase().replace(' ', '   ')}  `;
    const res = await api('POST', '/v1/entities/resolve', OWNER_TOKEN, { alias: messy });
    expect(res.body.resolution).toBe(`RESOLVED:${entity.entityId}`);
  });

  it('records unresolved alias occurrences and counts repeats', async () => {
    const alias = unique('Never Seen');
    const key = (await admin.query(
      `SELECT encode(digest(convert_to(canonical_alias($1),'UTF8'),'sha256'),'hex') AS hash`, [alias],
    )).rows[0].hash;

    expect((await api('POST', '/v1/entities/resolve', OWNER_TOKEN, { alias })).body.resolution).toBe('UNRESOLVED');
    expect((await api('POST', '/v1/entities/resolve', OWNER_TOKEN, { alias })).body.resolution).toBe('UNRESOLVED');

    const row = await admin.query('SELECT occurrences FROM unresolved_aliases WHERE alias_hash=$1', [key]);
    expect(row.rows[0].occurrences).toBe(2);
  });

  it('never merges on ambiguity and records every candidate', async () => {
    const alias = unique('Ambiguous Alias');
    const a = await createEntity(OWNER_TOKEN, GLOBAL_WS, alias);
    const b = await createEntity(OWNER_TOKEN, GLOBAL_WS, alias);

    const res = await api('POST', '/v1/entities/resolve', OWNER_TOKEN, { alias });
    expect(res.body.resolution).toBe('AMBIGUOUS');

    const entities = await admin.query(
      `SELECT status, merged_into_id FROM entities WHERE entity_id = ANY($1::uuid[])`,
      [[a.entityId, b.entityId]],
    );
    expect(entities.rows).toHaveLength(2);
    for (const row of entities.rows) {
      expect(row.status).toBe('ACTIVE');
      expect(row.merged_into_id).toBeNull();
    }
    const candidates = await admin.query(
      `SELECT candidate_entity_id FROM entity_resolution_candidates WHERE raw_alias=$1`,
      [alias],
    );
    expect(new Set(candidates.rows.map((r) => r.candidate_entity_id))).toEqual(new Set([a.entityId, b.entityId]));
  });

  it('does not resolve entities in workspaces the caller cannot read', async () => {
    const alias = unique('Hidden Alias');
    // The member's personal workspace is private: nobody else can read it.
    const hidden = await createEntity(MEMBER_TOKEN, PERSONAL_WS, alias);

    const res = await api('POST', '/v1/entities/resolve', REVIEWER_TOKEN, { alias });
    expect(res.body.resolution).toBe('UNRESOLVED');
    expect(JSON.stringify(res.body)).not.toContain(hidden.entityId);
  });

  it('resolves to the readable entity when the alias also exists in an unreadable workspace', async () => {
    const alias = unique('Mixed Alias');
    const shared = await createEntity(OWNER_TOKEN, GLOBAL_WS, alias);
    await createEntity(MEMBER_TOKEN, PERSONAL_WS, alias);

    const res = await api('POST', '/v1/entities/resolve', REVIEWER_TOKEN, { alias });
    expect(res.body.resolution).toBe(`RESOLVED:${shared.entityId}`);
  });

  it('does not record unresolved aliases for actors without curate', async () => {
    const alias = unique('Unrecorded Alias');
    const key = (await admin.query(
      `SELECT encode(digest(convert_to(canonical_alias($1),'UTF8'),'sha256'),'hex') AS hash`, [alias],
    )).rows[0].hash;

    const res = await api('POST', '/v1/entities/resolve', MEMBER_TOKEN, { alias });
    expect(res.body.resolution).toBe('UNRESOLVED');

    const row = await admin.query('SELECT 1 FROM unresolved_aliases WHERE alias_hash=$1', [key]);
    expect(row.rows).toHaveLength(0);
  });
});
