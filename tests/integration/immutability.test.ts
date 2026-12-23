import { describe, expect, it } from 'vitest';
import { OWNER_TOKEN, admin, createApprovedItem } from './helpers.js';

describe('immutability of evidence and entity links (audit CB-08)', () => {
  it('forbids changing or deleting evidence, but allows its status to change', async () => {
    const item = await createApprovedItem(OWNER_TOKEN, { type: 'FACT' });
    const evidence = await admin.query('SELECT evidence_id FROM knowledge_evidence WHERE revision_id=$1 LIMIT 1', [item.revisionId]);
    const evidenceId = evidence.rows[0].evidence_id;

    await expect(admin.query(`UPDATE knowledge_evidence SET quote='tampered' WHERE evidence_id=$1`, [evidenceId]))
      .rejects.toThrow(/immutable/);
    await expect(admin.query(`DELETE FROM knowledge_evidence WHERE evidence_id=$1`, [evidenceId]))
      .rejects.toThrow(/delete not allowed/);
    await expect(admin.query(`UPDATE knowledge_evidence SET status='REQUIRES_VERIFICATION' WHERE evidence_id=$1`, [evidenceId]))
      .resolves.toBeTruthy();
  });

  it('forbids changing or deleting entity links', async () => {
    const item = await createApprovedItem(OWNER_TOKEN, { type: 'FACT' });
    const links = await admin.query('SELECT link_id FROM knowledge_entity_links WHERE revision_id=$1 LIMIT 1', [item.revisionId]);
    if (!links.rows[0]) return;
    const linkId = links.rows[0].link_id;
    await expect(admin.query(`UPDATE knowledge_entity_links SET ordinal=99 WHERE link_id=$1`, [linkId]))
      .rejects.toThrow(/update not allowed/);
    await expect(admin.query(`DELETE FROM knowledge_entity_links WHERE link_id=$1`, [linkId]))
      .rejects.toThrow(/delete not allowed/);
  });
});
