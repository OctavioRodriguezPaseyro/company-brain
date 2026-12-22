import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { Identity } from '../../src/db.js';
import { ingestSourceRevision } from '../../src/services/ingestion.js';
import { normalizeText } from '../../src/text.js';
import {
  GLOBAL_WS, MEMBER_TOKEN, ORG_ID, OWNER_TOKEN, PERSONAL_WS, REVIEWER_TOKEN,
  admin, api, asCommitted, contextFor, createEntity, createSource, findTaskFor, openActor, unique,
} from './helpers.js';

async function ownerIdentity(): Promise<Identity> {
  const ctx = await contextFor(OWNER_TOKEN);
  return { ...ctx, scopes: ['*'], requestId: randomUUID() };
}

/** A bare source row (no revisions), so the test controls the revision history. */
async function newSource(token = OWNER_TOKEN, workspaceId = GLOBAL_WS): Promise<string> {
  const sourceId = randomUUID();
  const actor = await contextFor(token);
  await admin.query(
    `INSERT INTO sources(source_id, organization_id, workspace_id, kind, external_ref, title, created_by_type, created_by_id)
     VALUES ($1,$2,$3,'MANUAL',$4,'Test source','USER',$5)`,
    [sourceId, ORG_ID, workspaceId, `test:${sourceId}`, actor.actorId],
  );
  return sourceId;
}

describe('ingestion: source revisions (Phase 2 S1)', () => {
  it('normalizes extracted text: NFC, CRLF to LF, trailing whitespace stripped', () => {
    expect(normalizeText('a\r\nb  \r\nc\t')).toBe('a\nb\nc');
    expect(normalizeText('e\u0301')).toBe('\u00e9');
  });

  it('is idempotent for byte-identical content', async () => {
    const sourceId = await newSource();
    const identity = await ownerIdentity();
    const bytes = Buffer.from(`identical ${randomUUID()}`);
    const first = await asCommitted(identity, (c) => ingestSourceRevision(c, identity, {
      sourceId, rawBytes: bytes, mimeType: 'text/plain', extractedText: bytes.toString(),
    }));
    expect(first.duplicate).toBe(false);
    expect(first.revisionNumber).toBe(1);

    const second = await asCommitted(identity, (c) => ingestSourceRevision(c, identity, {
      sourceId, rawBytes: bytes, mimeType: 'text/plain', extractedText: bytes.toString(),
    }));
    expect(second.duplicate).toBe(true);
    expect(second.sourceRevisionId).toBe(first.sourceRevisionId);

    const count = await admin.query('SELECT count(*)::int AS n FROM source_revisions WHERE source_id=$1', [sourceId]);
    expect(count.rows[0].n).toBe(1);
    const actions = await admin.query(
      `SELECT action FROM audit_events
        WHERE target_id=$1 AND (action LIKE 'ingest.%' OR action='source.revision_created')
        ORDER BY seq`,
      [sourceId],
    );
    expect(actions.rows.map((r) => r.action)).toEqual(['source.revision_created', 'ingest.duplicate']);
  });

  it('creates a new revision and supersedes the previous current one', async () => {
    const sourceId = await newSource();
    const identity = await ownerIdentity();
    const first = await asCommitted(identity, (c) => ingestSourceRevision(c, identity, {
      sourceId, rawBytes: Buffer.from('v1'), mimeType: 'text/plain', extractedText: 'v1',
    }));
    const second = await asCommitted(identity, (c) => ingestSourceRevision(c, identity, {
      sourceId, rawBytes: Buffer.from('v2'), mimeType: 'text/plain', extractedText: 'v2',
    }));
    expect(second.revisionNumber).toBe(2);
    const rows = await admin.query(
      'SELECT revision_number, status FROM source_revisions WHERE source_id=$1 ORDER BY revision_number',
      [sourceId],
    );
    expect(rows.rows).toEqual([
      { revision_number: 1, status: 'SUPERSEDED' },
      { revision_number: 2, status: 'CURRENT' },
    ]);
  });

  it('rejects empty content and non-active sources', async () => {
    const sourceId = await newSource();
    const identity = await ownerIdentity();
    await expect(asCommitted(identity, (c) => ingestSourceRevision(c, identity, {
      sourceId, rawBytes: Buffer.alloc(0), mimeType: 'text/plain',
    }))).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

    await admin.query(`UPDATE sources SET status='DISCONTINUED' WHERE source_id=$1`, [sourceId]);
    await expect(asCommitted(identity, (c) => ingestSourceRevision(c, identity, {
      sourceId, rawBytes: Buffer.from('x'), mimeType: 'text/plain',
    }))).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('enforces workspace scope', async () => {
    const sourceId = await newSource(MEMBER_TOKEN, PERSONAL_WS);
    const identity = await ownerIdentity();
    await expect(asCommitted(identity, (c) => ingestSourceRevision(c, identity, {
      sourceId, rawBytes: Buffer.from('nope'), mimeType: 'text/plain',
    }))).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('marks evidence REQUIRES_VERIFICATION on source change without falsifying knowledge', async () => {
    const source = await createSource(OWNER_TOKEN, GLOBAL_WS);
    const entity = await createEntity(OWNER_TOKEN, GLOBAL_WS);
    const proposal = await api('POST', '/v1/knowledge/proposals', OWNER_TOKEN, {
      workspaceId: GLOBAL_WS, type: 'NOTE', title: unique('Evidence'), content: 'x',
      entityMentions: [entity.alias],
      evidence: [{ sourceRevisionId: source.sourceRevisionId, locator: { kind: 'text' }, quote: 'q' }],
    }, { 'idempotency-key': randomUUID() });
    expect(proposal.status).toBe(202);
    const task = await findTaskFor(proposal.body.knowledgeId);
    expect((await api('POST', `/v1/review-tasks/${task.review_task_id}/approve`, REVIEWER_TOKEN, {
      expectedCurrentRevisionId: null,
    })).status).toBe(200);

    const identity = await ownerIdentity();
    await asCommitted(identity, (c) => ingestSourceRevision(c, identity, {
      sourceId: source.sourceId, rawBytes: Buffer.from(`changed ${randomUUID()}`), mimeType: 'text/plain',
    }));

    const evidence = await admin.query('SELECT status FROM knowledge_evidence WHERE source_revision_id=$1', [source.sourceRevisionId]);
    expect(evidence.rows[0].status).toBe('REQUIRES_VERIFICATION');
    const item = await admin.query('SELECT status FROM knowledge_items WHERE knowledge_id=$1', [proposal.body.knowledgeId]);
    expect(item.rows[0].status).toBe('APPROVED');
  });

  it('serializes concurrent ingests of the same bytes into one revision', async () => {
    const sourceId = await newSource();
    const identity = await ownerIdentity();
    const bytes = Buffer.from(`concurrent ${randomUUID()}`);

    const a = await openActor(identity);
    const b = await openActor(identity);
    const pa = ingestSourceRevision(a.client, identity, { sourceId, rawBytes: bytes, mimeType: 'text/plain' });
    const pb = ingestSourceRevision(b.client, identity, { sourceId, rawBytes: bytes, mimeType: 'text/plain' });

    // The advisory lock decides who runs first; that holder must commit to let
    // the other continue, so commit whichever resolves first.
    const first = await Promise.race([
      pa.then((r) => ({ who: 'a' as const, r })),
      pb.then((r) => ({ who: 'b' as const, r })),
    ]);
    await (first.who === 'a' ? a : b).commit();
    const second = first.who === 'a' ? await pb : await pa;
    await (first.who === 'a' ? b : a).commit();
    const ra = first.who === 'a' ? first.r : second;
    const rb = first.who === 'a' ? second : first.r;

    expect([ra.duplicate, rb.duplicate].sort()).toEqual([false, true]);
    expect(ra.sourceRevisionId).toBe(rb.sourceRevisionId);
    const count = await admin.query(
      'SELECT count(*)::int AS n FROM source_revisions WHERE source_id=$1', [sourceId],
    );
    expect(count.rows[0].n).toBe(1);
  }, 60_000);
});
