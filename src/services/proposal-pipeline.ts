import type { PoolClient } from 'pg';
import type { Identity } from '../db.js';
import { fail } from '../errors.js';
import { fingerprint } from '../hash.js';
import { validateCandidate, type Candidate } from '../ingestion/candidates.js';
import { scanContent, shouldQuarantine, type SuspiciousSignal } from '../ingestion/scan.js';
import type { Passage } from '../text.js';
import { writeAuditEvent } from './audit.js';
import { createProposal, type ProposalResult } from './knowledge.js';

export interface SubmitProposalInput {
  workspaceId: string;
  sourceRevisionId: string;
  candidate: unknown;
  passages: Passage[];
  idemKey: string;
}

export interface SubmitProposalResult extends ProposalResult {
  suspiciousSignals: SuspiciousSignal[];
  duplicateConflicts: number;
}

/**
 * Stage 8-10 of the pipeline (06 §3.1): a candidate is validated against its
 * passages, scanned, then created as one immutable revision in a single
 * transaction. HIGH signals create it in QUARANTINED state; a near duplicate
 * records a conflict and never merges.
 */
export async function submitExtractedProposal(
  client: PoolClient,
  identity: Identity,
  input: SubmitProposalInput,
): Promise<SubmitProposalResult> {
  const validation = validateCandidate(input.candidate, input.passages);
  if (!validation.ok) {
    fail('VALIDATION_ERROR', 'candidate rejected', { fieldErrors: validation.errors });
  }
  const candidate: Candidate = validation.candidate!;
  const signals = scanContent(
    [candidate.title, candidate.content, ...input.passages.map((p) => p.text)].join('\n'),
  );

  const evidence = candidate.evidence.map((item) => {
    const passage = input.passages.find((p) => p.passageId === item.passageId)!;
    return {
      sourceRevisionId: input.sourceRevisionId,
      locator: {
        kind: 'text',
        passageId: passage.passageId,
        charStart: passage.locator.charStart,
        charEnd: passage.locator.charEnd,
      },
      quote: item.quote,
    };
  });

  const result = await createProposal(client, identity, {
    workspaceId: input.workspaceId,
    type: candidate.type,
    title: candidate.title,
    content: candidate.content,
    claims: candidate.claims,
    evidence,
  }, input.idemKey, { initialStatus: shouldQuarantine(signals) ? 'QUARANTINED' : 'PENDING_REVIEW' });

  let duplicateConflicts = 0;
  if (!result.replayed) {
    duplicateConflicts = await recordNearDuplicates(client, identity, input.workspaceId, result.value, candidate.content);
  }
  return { ...result.value, suspiciousSignals: signals, duplicateConflicts };
}

/**
 * pg_trgm near-duplicate scan. Only actors who may review can write conflict
 * rows (RLS), so for others the count stays 0 and the proposal is unchanged.
 */
async function recordNearDuplicates(
  client: PoolClient,
  identity: Identity,
  workspaceId: string,
  proposal: ProposalResult,
  content: string,
): Promise<number> {
  const allowed = await client.query(`SELECT has_permission('review', $1) AS allowed`, [workspaceId]);
  if (!allowed.rows[0]?.allowed) return 0;

  const similar = await client.query(
    `SELECT k.knowledge_id, r.revision_id, similarity(r.content, $1) AS score
       FROM knowledge_items k
       JOIN knowledge_revisions r ON r.revision_id = k.current_revision_id
      WHERE k.organization_id = current_org_id()
        AND k.status IN ('APPROVED','STALE')
        AND similarity(r.content, $1) >= 0.85
      ORDER BY score DESC LIMIT 5`,
    [content],
  );
  for (const row of similar.rows) {
    const description = `near duplicate (trigram score ${Number(row.score).toFixed(2)})`;
    await client.query(
      `INSERT INTO conflicts(organization_id, kind, status, involved_revision_ids,
          detected_by, detected_by_id, detection_method, description, payload_hash)
       VALUES ($1,'DUPLICATE','OPEN',$2::uuid[],$3,$4,'RULE',$5,$6)`,
      [identity.organizationId, [proposal.revisionId, row.revision_id], identity.actorType, identity.actorId,
       description, fingerprint({ kind: 'DUPLICATE', revisions: [proposal.revisionId, row.revision_id] })],
    );
    await writeAuditEvent(client, identity, {
      action: 'conflict.detected', targetType: 'KNOWLEDGE', targetId: proposal.knowledgeId,
      metadata: { kind: 'DUPLICATE', otherKnowledgeId: String(row.knowledge_id) },
    });
  }
  return similar.rowCount ?? 0;
}
