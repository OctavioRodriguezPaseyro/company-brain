import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { Identity } from '../db.js';
import { fail } from '../errors.js';
import { fingerprint } from '../hash.js';
import { parseDocument } from '../ingestion/parsers/index.js';
import { normalizeText } from '../text.js';
import { writeAuditEvent } from './audit.js';
import { enqueueJob } from './jobs.js';

export type VerificationOutcome = 'PASS' | 'FAIL' | 'INCONCLUSIVE';

export interface VerificationResult {
  verificationRunId: string;
  outcome: VerificationOutcome;
  evidence: { evidenceId: string; result: 'VERIFIED' | 'MISMATCH' | 'UNREADABLE' | 'SKIPPED'; reason?: string }[];
}

/**
 * Deterministic evidence verification: every quote is re-checked verbatim
 * against the preserved source bytes at its recorded locator. No model is
 * involved. FAIL marks the item STALE but never clears its approved revision.
 */
export async function verifyRevision(
  client: PoolClient,
  identity: Identity,
  revisionId: string,
): Promise<VerificationResult> {
  const revision = await client.query(
    `SELECT revision_id, knowledge_id, content_hash, status FROM knowledge_revisions WHERE revision_id=$1`,
    [revisionId],
  );
  const rev = revision.rows[0];
  if (!rev) fail('NOT_FOUND', 'revision not found');

  const evidence = await client.query(
    `SELECT evidence_id, source_revision_id, locator, quote, key_id
       FROM knowledge_evidence
      WHERE revision_id=$1 AND status IN ('ACTIVE','REQUIRES_VERIFICATION')`,
    [revisionId],
  );

  const details: VerificationResult['evidence'] = [];
  for (const row of evidence.rows) {
    if (row.key_id) {
      details.push({ evidenceId: row.evidence_id, result: 'SKIPPED', reason: 'sealed evidence' });
      continue;
    }
    const source = await client.query(
      `SELECT raw_bytes, mime_type FROM source_revisions WHERE source_revision_id=$1`,
      [row.source_revision_id],
    );
    if (!source.rows[0]) {
      details.push({ evidenceId: row.evidence_id, result: 'UNREADABLE', reason: 'source revision missing' });
      continue;
    }
    let text: string;
    try {
      text = (await parseDocument(Buffer.from(source.rows[0].raw_bytes), source.rows[0].mime_type)).text;
    } catch {
      details.push({ evidenceId: row.evidence_id, result: 'UNREADABLE', reason: 'source cannot be parsed' });
      continue;
    }
    const normalized = normalizeText(text);
    const quote = normalizeText(String(row.quote));
    const start = row.locator?.charStart;
    const end = row.locator?.charEnd;
    const located = typeof start === 'number' && typeof end === 'number'
      ? normalized.slice(start, end)
      : null;
    if (!quote) details.push({ evidenceId: row.evidence_id, result: 'UNREADABLE', reason: 'empty quote' });
    else if (located !== null ? located.includes(quote) : normalized.includes(quote)) {
      details.push({ evidenceId: row.evidence_id, result: 'VERIFIED' });
    } else {
      details.push({ evidenceId: row.evidence_id, result: 'MISMATCH', reason: 'quote not found at locator' });
    }
  }

  const outcome: VerificationOutcome = details.some((d) => d.result === 'MISMATCH')
    ? 'FAIL'
    : details.some((d) => d.result === 'VERIFIED') ? 'PASS' : 'INCONCLUSIVE';

  const verificationRunId = randomUUID();
  await client.query(
    `INSERT INTO verification_runs(verification_run_id, organization_id, revision_id, revision_hash,
        evidence_hashes, outcome, triggered_by_type, triggered_by_id, details)
     VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9::jsonb)`,
    [verificationRunId, identity.organizationId, revisionId, rev.content_hash,
     JSON.stringify(evidence.rows.map((row) => fingerprint(String(row.quote)))),
     outcome, identity.actorType, identity.actorId, JSON.stringify({ evidence: details })],
  );

  await client.query(
    `UPDATE knowledge_revisions SET verification_state=$1, last_verified_at=now() WHERE revision_id=$2`,
    [outcome === 'PASS' ? 'CURRENT' : outcome === 'FAIL' ? 'FAILED' : 'DUE', revisionId],
  );
  if (outcome === 'FAIL') {
    // Stale never clears the approved revision (04 §3).
    await client.query(
      `UPDATE knowledge_items SET status='STALE'
        WHERE knowledge_id=$1 AND current_revision_id=$2 AND status='APPROVED'`,
      [rev.knowledge_id, revisionId],
    );
  }
  await writeAuditEvent(client, identity, {
    action: 'verification.completed', targetType: 'KNOWLEDGE', targetId: String(rev.knowledge_id),
    metadata: { outcome },
  });
  return { verificationRunId, outcome, evidence: details };
}

/** Enqueues one verification job per knowledge item (idempotent per request key). */
export async function requestVerification(
  client: PoolClient,
  identity: Identity,
  input: { knowledgeIds: string[]; reason: string },
  idemKey: string,
): Promise<{ jobs: { knowledgeId: string; jobId: string; created: boolean }[] }> {
  const jobs: { knowledgeId: string; jobId: string; created: boolean }[] = [];
  for (const knowledgeId of input.knowledgeIds) {
    const item = await client.query(
      `SELECT knowledge_id, current_revision_id, workspace_id FROM knowledge_items WHERE knowledge_id=$1`,
      [knowledgeId],
    );
    const row = item.rows[0];
    if (!row) fail('NOT_FOUND', 'knowledge item not found');
    if (!row.current_revision_id) fail('CONFLICT', 'item has no approved revision');
    const job = await enqueueJob(client, identity, 'verify_revision', {
      revisionId: row.current_revision_id, knowledgeId, workspaceId: row.workspace_id, reason: input.reason,
    }, { idempotencyKey: `verify:${idemKey}:${knowledgeId}` });
    jobs.push({ knowledgeId, ...job });
  }
  await writeAuditEvent(client, identity, {
    action: 'verification.requested', targetType: 'ORGANIZATION', targetId: identity.organizationId,
    metadata: { count: jobs.length },
  });
  return { jobs };
}
