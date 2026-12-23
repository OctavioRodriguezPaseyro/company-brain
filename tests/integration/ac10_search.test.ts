import { describe, expect, it } from 'vitest';
import {
  GLOBAL_WS, OWNER_TOKEN, PROJECT_WS,
  admin, api, createApprovedItem, createProposal, unique,
} from './helpers.js';

describe('AC-10 lexical search is ACL-filtered and returns provenance', () => {
  it('returns approved items with evidence provenance', async () => {
    const term = unique('Searchable');
    const item = await createApprovedItem(OWNER_TOKEN, { title: term, content: `${term} body` });
    const res = await api('GET', `/v1/knowledge?query=${encodeURIComponent(term)}`, OWNER_TOKEN);
    expect(res.status).toBe(200);
    const hit = res.body.results.find((r: any) => r.knowledge_id === item.knowledgeId);
    expect(hit).toBeTruthy();
    expect(hit.status).toBe('APPROVED');
    expect(hit.evidence.length).toBeGreaterThan(0);
    expect(hit.evidence[0].source_title).toBeTruthy();
    expect(res.body.meta.queryId).toBeTruthy();
  });

  it('does not return pending proposals', async () => {
    const term = unique('PendingOnly');
    const proposal = await createProposal(OWNER_TOKEN, { type: 'NOTE', title: term, content: term });
    expect(proposal.status).toBe(202);
    const res = await api('GET', `/v1/knowledge?query=${encodeURIComponent(term)}`, OWNER_TOKEN);
    expect(res.body.results).toEqual([]);
  });

  it('includes stale items by default and filters them on request', async () => {
    const term = unique('StaleItem');
    const item = await createApprovedItem(OWNER_TOKEN, { title: term, content: term });
    await admin.query(`UPDATE knowledge_items SET status='STALE' WHERE knowledge_id=$1`, [item.knowledgeId]);

    const byDefault = await api('GET', `/v1/knowledge?query=${encodeURIComponent(term)}`, OWNER_TOKEN);
    expect(byDefault.body.results.map((r: any) => r.knowledge_id)).toContain(item.knowledgeId);

    const approvedOnly = await api('GET', `/v1/knowledge?query=${encodeURIComponent(term)}&statuses=APPROVED`, OWNER_TOKEN);
    expect(approvedOnly.body.results.map((r: any) => r.knowledge_id)).not.toContain(item.knowledgeId);
  });

  it('filters by type and workspace', async () => {
    const term = unique('Filtered');
    const fact = await createApprovedItem(OWNER_TOKEN, { type: 'FACT', title: `${term} fact`, content: term });
    const note = await createApprovedItem(OWNER_TOKEN, { type: 'NOTE', title: `${term} note`, content: term });
    const project = await createApprovedItem(OWNER_TOKEN, { workspaceId: PROJECT_WS, type: 'NOTE', title: `${term} project`, content: term });

    const facts = await api('GET', `/v1/knowledge?query=${encodeURIComponent(term)}&types=FACT`, OWNER_TOKEN);
    expect(facts.body.results.map((r: any) => r.knowledge_id)).toEqual([fact.knowledgeId]);

    const global = await api('GET', `/v1/knowledge?query=${encodeURIComponent(term)}&workspaceId=${GLOBAL_WS}`, OWNER_TOKEN);
    const ids = global.body.results.map((r: any) => r.knowledge_id);
    expect(ids).toContain(fact.knowledgeId);
    expect(ids).toContain(note.knowledgeId);
    expect(ids).not.toContain(project.knowledgeId);
  });

  it('applies bitemporal as-of filtering', async () => {
    const term = unique('FutureValid');
    const future = new Date(Date.now() + 365 * 24 * 3600 * 1000).toISOString();
    const item = await createApprovedItem(OWNER_TOKEN, { title: term, content: term, validFrom: future });

    const now = await api('GET', `/v1/knowledge?query=${encodeURIComponent(term)}`, OWNER_TOKEN);
    expect(now.body.results.map((r: any) => r.knowledge_id)).not.toContain(item.knowledgeId);

    const later = new Date(Date.now() + 400 * 24 * 3600 * 1000).toISOString();
    const asOf = await api('GET', `/v1/knowledge?query=${encodeURIComponent(term)}&asOfValid=${encodeURIComponent(later)}`, OWNER_TOKEN);
    expect(asOf.body.results.map((r: any) => r.knowledge_id)).toContain(item.knowledgeId);
  });

  it('matches documents in their own language, not just english', async () => {
    const item = await createApprovedItem(OWNER_TOKEN, {
      type: 'NOTE', language: 'es', title: unique('Aviso'), content: 'políticas de reembolso', claims: false,
      entityMentions: [],
    });
    const res = await api('GET', `/v1/knowledge?query=${encodeURIComponent('políticas')}`, OWNER_TOKEN);
    expect(res.body.results.map((r: any) => r.knowledge_id)).toContain(item.knowledgeId);
  });

  it('returns REQUIRES_VERIFICATION evidence flagged instead of hiding it', async () => {
    const term = unique('FlaggedEvidence');
    const item = await createApprovedItem(OWNER_TOKEN, { title: term, content: `${term} body` });
    await admin.query(`UPDATE knowledge_evidence SET status='REQUIRES_VERIFICATION' WHERE revision_id=$1`, [item.revisionId]);

    const res = await api('GET', `/v1/knowledge?query=${encodeURIComponent(term)}`, OWNER_TOKEN);
    const hit = res.body.results.find((r: any) => r.knowledge_id === item.knowledgeId);
    expect(hit.evidence).toHaveLength(1);
    expect(hit.evidence[0].status).toBe('REQUIRES_VERIFICATION');
    expect(hit.evidence[0].authoritative).toBe(false);

    const detail = await api('GET', `/v1/knowledge/${item.knowledgeId}`, OWNER_TOKEN);
    expect(detail.body.evidence[0].status).toBe('REQUIRES_VERIFICATION');
    expect(detail.body.evidence[0].authoritative).toBe(false);
  });
});
