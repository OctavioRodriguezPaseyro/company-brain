import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { primeAclCache, type Identity } from '../db.js';
import { fail } from '../errors.js';
import { contentHash, fingerprint } from '../hash.js';
import { withIdempotency } from '../idempotency.js';
import type { ClaimInput, EvidenceInput, ProposalInput } from '../types.js';
import { getKms, openField, sealFields } from '../crypto/content.js';
import { writeAuditEvent } from './audit.js';
import { requireResolved } from './entities.js';
import { isKeyUsable } from './erasure.js';
import { ensureUserKey } from './user-keys.js';

const HASH_ALGORITHM = 'SHA-256';
const CANON_VERSION = 'CH-CANON-v1';

interface BuiltClaim {
  claimId: string;
  subjectEntityId: string;
  predicate: string;
  objectKind: string;
  objectEntityId: string | null;
  objectLiteral: Record<string, unknown> | null;
  qualifiers: Record<string, unknown>;
  polarity: string;
  assertionMode: string;
  validFrom: string | null;
  validUntil: string | null;
}

interface EntityLink {
  entityId: string;
  role: string;
  ordinal: number;
}

interface EvidenceRow {
  sourceRevisionId: string;
  locator: Record<string, unknown>;
  quote: string;
  quoteHash?: string;
  extractionMethod: string;
}

async function buildClaims(
  client: PoolClient,
  workspaceId: string,
  language: string,
  claimInputs: ClaimInput[] | undefined,
  entityMentions: string[] | undefined,
  defaults: { validFrom?: string | null; validUntil?: string | null } = {},
): Promise<{ claims: BuiltClaim[]; entityLinks: EntityLink[] }> {
  const claims: BuiltClaim[] = [];
  const entityLinks: EntityLink[] = [];
  let ordinal = 0;

  for (const claim of claimInputs ?? []) {
    const subject = await requireResolved(client, claim.subjectAlias, 'claims.subjectAlias', language, workspaceId);
    let objectEntityId: string | null = null;
    if (claim.objectKind === 'ENTITY') {
      if (!claim.objectAlias) fail('VALIDATION_ERROR', 'objectAlias required', { fieldErrors: [{ field: 'claims.objectAlias', code: 'alias_unresolved' }] });
      objectEntityId = await requireResolved(client, claim.objectAlias, 'claims.objectAlias', language, workspaceId);
    }
    claims.push({
      claimId: randomUUID(),
      subjectEntityId: subject,
      predicate: /^[a-z_]{2,60}$/.test(claim.predicate) ? claim.predicate : 'unclassified',
      objectKind: claim.objectKind,
      objectEntityId,
      objectLiteral: claim.objectLiteral ?? null,
      qualifiers: claim.qualifiers ?? {},
      polarity: claim.polarity ?? 'ASSERT',
      assertionMode: claim.assertionMode ?? 'FACTUAL',
      validFrom: claim.validFrom ?? defaults.validFrom ?? null,
      validUntil: claim.validUntil ?? defaults.validUntil ?? null,
    });
    entityLinks.push({ entityId: subject, role: 'SUBJECT', ordinal: ordinal++ });
    if (objectEntityId) entityLinks.push({ entityId: objectEntityId, role: 'OBJECT', ordinal: ordinal++ });
  }

  for (const alias of entityMentions ?? []) {
    const resolved = await requireResolved(client, alias, 'entityMentions', language, workspaceId);
    if (!entityLinks.some((link) => link.entityId === resolved)) {
      entityLinks.push({ entityId: resolved, role: 'MENTIONED', ordinal: ordinal++ });
    }
  }
  return { claims, entityLinks };
}

/** Semantic claim fields only: generated row ids never enter the hash. */
function semanticClaims(claims: BuiltClaim[]): Record<string, unknown>[] {
  return claims.map(({ claimId: _claimId, ...semantic }) => semantic);
}

async function assertEvidenceReadable(client: PoolClient, evidence: EvidenceRow[]): Promise<void> {
  for (const item of evidence) {
    const exists = await client.query('SELECT 1 FROM source_revisions WHERE source_revision_id=$1', [item.sourceRevisionId]);
    if (exists.rowCount === 0) {
      fail('VALIDATION_ERROR', 'unknown source revision', { fieldErrors: [{ field: 'evidence.sourceRevisionId', code: 'evidence_quote_mismatch' }] });
    }
  }
}

async function insertRevisionChildren(
  client: PoolClient,
  organizationId: string,
  revisionId: string,
  claims: BuiltClaim[],
  entityLinks: EntityLink[],
  evidence: EvidenceRow[],
  seal?: { keyId: string },
): Promise<void> {
  for (const claim of claims) {
    await client.query(
      `INSERT INTO knowledge_claims(claim_id, organization_id, revision_id, subject_entity_id, predicate,
          object_kind, object_entity_id, object_literal, qualifiers, polarity, assertion_mode,
          valid_from, valid_until)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10,$11,$12,$13)`,
      [claim.claimId, organizationId, revisionId, claim.subjectEntityId, claim.predicate,
       claim.objectKind, claim.objectEntityId, JSON.stringify(claim.objectLiteral), JSON.stringify(claim.qualifiers),
       claim.polarity, claim.assertionMode, claim.validFrom, claim.validUntil],
    );
  }
  for (const link of entityLinks) {
    await client.query(
      `INSERT INTO knowledge_entity_links(organization_id, revision_id, entity_id, role, ordinal)
       VALUES ($1,$2,$3,$4,$5)`,
      [organizationId, revisionId, link.entityId, link.role, link.ordinal],
    );
  }
  for (const item of evidence) {
    let quote = item.quote;
    let quoteCiphertext: Buffer | null = null;
    let wrappedDek: Buffer | null = null;
    let keyId: string | null = null;
    if (seal) {
      const kms = getKms();
      if (!kms) fail('PROVIDER_UNAVAILABLE', 'personal content encryption is not configured');
      const sealed = sealFields(kms, seal.keyId, [item.quote]);
      quote = '[encrypted]';
      quoteCiphertext = sealed.ciphertexts[0]!;
      wrappedDek = sealed.wrappedDek;
      keyId = sealed.keyId;
    }
    await client.query(
      `INSERT INTO knowledge_evidence(organization_id, revision_id, source_revision_id, locator,
          quote, quote_hash, quote_ciphertext, wrapped_dek, key_id, extraction_method, status)
       VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7,$8,$9,$10,'ACTIVE')`,
      [organizationId, revisionId, item.sourceRevisionId, JSON.stringify(item.locator), quote,
       item.quoteHash ?? fingerprint(item.quote), quoteCiphertext, wrappedDek, keyId, item.extractionMethod],
    );
  }
}

export interface ProposalResult {
  knowledgeId: string;
  revisionId: string;
  contentHash: string;
  status: 'PENDING_REVIEW' | 'QUARANTINED';
  reviewRequired: true;
}

export async function createProposal(
  client: PoolClient,
  identity: Identity,
  input: ProposalInput,
  idemKey: string,
  options: { initialStatus?: 'PENDING_REVIEW' | 'QUARANTINED' } = {},
): Promise<{ value: ProposalResult; status: number; replayed: boolean }> {
  const initialStatus = options.initialStatus ?? 'PENDING_REVIEW';
  const access = await client.query(
    `SELECT w.kind,
            has_permission('propose', w.workspace_id) OR has_permission('create', w.workspace_id) AS may_propose
       FROM workspaces w WHERE w.workspace_id=$1 AND can_read_workspace(w.workspace_id)`,
    [input.workspaceId],
  );
  if (access.rowCount === 0) fail('NOT_FOUND', 'workspace not found');
  if (!access.rows[0].may_propose) fail('FORBIDDEN', 'propose permission required');
  // Personal-scope rows are visible only to their owner (p_items), so a
  // non-human actor cannot own them: reject explicitly instead of failing the
  // owner_user_id foreign key (CB-19).
  if (access.rows[0].kind === 'PERSONAL' && identity.actorType !== 'USER') {
    fail('FORBIDDEN', 'personal content can only be proposed by its owner');
  }
  const ownerUserId = access.rows[0].kind === 'PERSONAL' ? identity.actorId : null;

  const language = input.language ?? 'en';
  const { claims, entityLinks } = await buildClaims(
    client, input.workspaceId, language, input.claims, input.entityMentions,
    { validFrom: input.validFrom, validUntil: input.validUntil },
  );
  // Canonical content is semantic only: generated row ids must never enter the hash.
  const hash = contentHash({
    title: input.title,
    content: input.content,
    structured: input.structured ?? {},
    language,
    validFrom: input.validFrom ?? null,
    validUntil: input.validUntil ?? null,
    claims: semanticClaims(claims),
    entityLinks,
  });
  const fp = fingerprint({ operation: 'propose_knowledge', input, contentHash: hash });

  return withIdempotency(client, identity, idemKey, 'propose_knowledge', fp, async () => {
    const evidence = input.evidence ?? [];
    if (['FACT', 'DECISION', 'PLAYBOOK'].includes(input.type) && evidence.length === 0) {
      fail('VALIDATION_ERROR', 'evidence required', { fieldErrors: [{ field: 'evidence', code: 'missing_evidence' }] });
    }
    await assertEvidenceReadable(client, evidence.map((item) => ({
      sourceRevisionId: item.sourceRevisionId,
      locator: item.locator,
      quote: item.quote,
      extractionMethod: item.extractionMethod ?? 'HUMAN',
    })));

    const itemResult = await client.query(
      `INSERT INTO knowledge_items(organization_id, workspace_id, type, status, authority,
          created_by_type, created_by_id, owner_user_id)
       VALUES ($1,$2,$3,$4,'UNVERIFIED_MANUAL',$5,$6,$7) RETURNING knowledge_id`,
      [identity.organizationId, input.workspaceId, input.type, initialStatus,
       identity.actorType, identity.actorId, ownerUserId],
    );
    const knowledgeId = String(itemResult.rows[0].knowledge_id);

    // Personal-scope content is sealed at write: ciphertext columns hold the
    // data, the plaintext columns hold a tombstone (05 §8.2, 03 §8).
    let sealedRevision: {
      contentCiphertext: Buffer; structuredCiphertext: Buffer; wrappedDek: Buffer; keyId: string;
    } | null = null;
    if (ownerUserId) {
      const kms = getKms();
      if (!kms) fail('PROVIDER_UNAVAILABLE', 'personal content encryption is not configured');
      const keyId = await ensureUserKey(client, ownerUserId);
      const sealed = sealFields(kms, keyId, [input.content, JSON.stringify(input.structured ?? {})]);
      sealedRevision = {
        contentCiphertext: sealed.ciphertexts[0]!,
        structuredCiphertext: sealed.ciphertexts[1]!,
        wrappedDek: sealed.wrappedDek,
        keyId,
      };
    }

    // No RETURNING: the SELECT policy cannot see a revision that was not
    // committed yet, and RETURNING is filtered through it.
    const revisionId = randomUUID();
    await client.query(
      `INSERT INTO knowledge_revisions(revision_id, organization_id, knowledge_id, revision_number, title, content,
          structured, language, content_hash, authority, status, valid_from, valid_until,
          created_by_type, created_by_id, proposal_key,
          content_ciphertext, structured_ciphertext, wrapped_dek, key_id)
       VALUES ($1,$2,$3,1,$4,$5,$6::jsonb,$7,$8,'UNVERIFIED_MANUAL',$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
      [revisionId, identity.organizationId, knowledgeId, input.title,
       sealedRevision ? '[encrypted]' : input.content,
       sealedRevision ? '{}' : JSON.stringify(input.structured ?? {}),
       language, hash, initialStatus, input.validFrom ?? null, input.validUntil ?? null,
       identity.actorType, identity.actorId, idemKey,
       sealedRevision?.contentCiphertext ?? null, sealedRevision?.structuredCiphertext ?? null,
       sealedRevision?.wrappedDek ?? null, sealedRevision?.keyId ?? null],
    );

    await insertRevisionChildren(
      client, identity.organizationId, revisionId, claims, entityLinks,
      evidence.map((item) => ({
        sourceRevisionId: item.sourceRevisionId,
        locator: item.locator,
        quote: item.quote,
        extractionMethod: item.extractionMethod ?? 'HUMAN',
      })),
      sealedRevision ? { keyId: sealedRevision.keyId } : undefined,
    );
    await client.query(
      `INSERT INTO review_tasks(organization_id, target_type, target_id, revision_id, content_hash, status, workspace_id)
       VALUES ($1,'KNOWLEDGE_REVISION',$2,$3,$4,'CREATED',$5)`,
      [identity.organizationId, knowledgeId, revisionId, hash, input.workspaceId],
    );
    await writeAuditEvent(client, identity, {
      action: 'proposal.created', targetType: 'KNOWLEDGE', targetId: knowledgeId, afterHash: hash,
    });
    return {
      value: { knowledgeId, revisionId, contentHash: hash, status: initialStatus, reviewRequired: true },
      status: 202,
    };
  });
}

export interface ModifyInput {
  title?: string;
  content?: string;
  structured?: Record<string, unknown>;
  language?: string;
  validFrom?: string | null;
  validUntil?: string | null;
  claims?: ClaimInput[];
  entityMentions?: string[];
  evidence?: EvidenceInput[];
  comment: string;
}

export interface ModifyResult {
  knowledgeId: string;
  previousRevisionId: string;
  revisionId: string;
  contentHash: string;
  reviewId: string;
  status: 'PENDING_REVIEW';
}

/**
 * MODIFY review decision (04 §8): the old revision is rejected, a new revision
 * with a new hash is created, a new review task is opened and no approval
 * carries over.
 */
interface RevisionContent {
  claims: BuiltClaim[];
  entityLinks: EntityLink[];
  evidence: EvidenceRow[];
}

/**
 * Content of a new revision for an existing item: freshly built from input, or
 * copied verbatim (semantics, locators, quote hashes) from the base revision.
 */
async function revisionContent(
  client: PoolClient,
  params: {
    workspaceId: string;
    language: string;
    baseRevisionId: string;
    validFrom?: string | null;
    validUntil?: string | null;
    claims?: ClaimInput[];
    entityMentions?: string[];
    evidence?: EvidenceInput[];
  },
): Promise<RevisionContent> {
  let claims: BuiltClaim[];
  let entityLinks: EntityLink[];
  if (params.claims !== undefined || params.entityMentions !== undefined) {
    ({ claims, entityLinks } = await buildClaims(
      client, params.workspaceId, params.language, params.claims, params.entityMentions,
      { validFrom: params.validFrom, validUntil: params.validUntil },
    ));
  } else {
    const copiedClaims = await client.query(`SELECT * FROM knowledge_claims WHERE revision_id=$1 ORDER BY created_at`, [params.baseRevisionId]);
    claims = copiedClaims.rows.map((claim: any) => ({
      claimId: randomUUID(),
      subjectEntityId: claim.subject_entity_id,
      predicate: claim.predicate,
      objectKind: claim.object_kind,
      objectEntityId: claim.object_entity_id,
      objectLiteral: claim.object_literal,
      qualifiers: claim.qualifiers,
      polarity: claim.polarity,
      assertionMode: claim.assertion_mode,
      validFrom: claim.valid_from,
      validUntil: claim.valid_until,
    }));
    const copiedLinks = await client.query(
      `SELECT entity_id, role, ordinal FROM knowledge_entity_links WHERE revision_id=$1 ORDER BY ordinal`,
      [params.baseRevisionId],
    );
    entityLinks = copiedLinks.rows.map((link: any) => ({ entityId: link.entity_id, role: link.role, ordinal: link.ordinal }));
  }

  let evidence: EvidenceRow[];
  if (params.evidence !== undefined) {
    evidence = params.evidence.map((item) => ({
      sourceRevisionId: item.sourceRevisionId,
      locator: item.locator,
      quote: item.quote,
      extractionMethod: item.extractionMethod ?? 'HUMAN',
    }));
    await assertEvidenceReadable(client, evidence);
  } else {
    const copied = await client.query(
      `SELECT source_revision_id, locator, quote, quote_hash, extraction_method
         FROM knowledge_evidence WHERE revision_id=$1`,
      [params.baseRevisionId],
    );
    evidence = copied.rows.map((item: any) => ({
      sourceRevisionId: item.source_revision_id,
      locator: item.locator,
      quote: item.quote,
      quoteHash: item.quote_hash,
      extractionMethod: item.extraction_method,
    }));
  }
  return { claims, entityLinks, evidence };
}

export async function modifyRevision(
  client: PoolClient,
  identity: Identity,
  taskId: string,
  input: ModifyInput,
): Promise<ModifyResult> {
  if (identity.actorType !== 'USER') fail('FORBIDDEN', 'only human reviewers may modify proposals');
  if (!input.comment) fail('VALIDATION_ERROR', 'comment required', { fieldErrors: [{ field: 'comment', code: 'invalid_value' }] });

  const task = await client.query(
    `SELECT t.review_task_id, t.status AS task_status, t.target_id, t.revision_id,
            i.organization_id, i.workspace_id,
            r.revision_number, r.title, r.content, r.structured, r.language,
            r.content_hash, r.authority, r.valid_from, r.valid_until, r.status AS revision_status, r.key_id
       FROM review_tasks t
       JOIN knowledge_items i ON i.knowledge_id = t.target_id
       JOIN knowledge_revisions r ON r.revision_id = t.revision_id
      WHERE t.review_task_id=$1 FOR UPDATE OF t`,
    [taskId],
  );
  const row = task.rows[0];
  if (!row) fail('NOT_FOUND', 'review task not found');
  if (!['CREATED', 'ASSIGNED', 'IN_PROGRESS'].includes(String(row.task_status))) {
    fail('CONFLICT', 'review task already decided');
  }
  if (row.revision_status !== 'PENDING_REVIEW') fail('STALE_REVISION', 'revision is not pending review');
  if (row.key_id) fail('CONFLICT', 'sealed personal content cannot be revised yet');
  const allowed = await client.query(`SELECT has_permission('review', $1) AS allowed`, [row.workspace_id]);
  if (!allowed.rows[0]?.allowed) fail('FORBIDDEN', 'review permission required');

  const language = input.language ?? String(row.language);
  const validFrom = input.validFrom !== undefined ? input.validFrom : row.valid_from;
  const validUntil = input.validUntil !== undefined ? input.validUntil : row.valid_until;

  const { claims, entityLinks, evidence } = await revisionContent(client, {
    workspaceId: String(row.workspace_id),
    language,
    baseRevisionId: String(row.revision_id),
    validFrom,
    validUntil,
    claims: input.claims,
    entityMentions: input.entityMentions,
    evidence: input.evidence,
  });

  const title = input.title ?? String(row.title);
  const content = input.content ?? String(row.content);
  const structured = input.structured ?? row.structured;
  const hash = contentHash({
    title,
    content,
    structured: structured ?? {},
    language,
    validFrom: validFrom ?? null,
    validUntil: validUntil ?? null,
    claims: semanticClaims(claims),
    entityLinks,
  });

  const role = await client.query(
    `SELECT role FROM organization_members
      WHERE organization_id=$1 AND user_id=$2 AND revoked_at IS NULL`,
    [row.organization_id, identity.actorId],
  );
  const reviewId = randomUUID();
  await client.query(
    `INSERT INTO reviews(review_id, organization_id, target_type, target_id, revision_id, content_hash,
        hash_algorithm, canonicalization_version, decision, reviewer_id, reviewer_role, decision_context, comments)
     VALUES ($1,$2,'KNOWLEDGE_REVISION',$3,$4,$5,
        (SELECT hash_algorithm FROM knowledge_revisions WHERE revision_id=$4),
        (SELECT canonicalization_version FROM knowledge_revisions WHERE revision_id=$4),
        'MODIFY',$6,$7,$8::jsonb,$9)`,
    [reviewId, row.organization_id, row.target_id, row.revision_id, row.content_hash,
     identity.actorId, String(role.rows[0]?.role ?? 'MEMBER'), JSON.stringify({ newContentHash: hash }), input.comment],
  );

  // Old revision and task are closed before the replacement revision exists.
  await client.query(`UPDATE knowledge_revisions SET status='REJECTED' WHERE revision_id=$1`, [row.revision_id]);
  await client.query(`UPDATE review_tasks SET status='CANCELLED' WHERE review_task_id=$1`, [taskId]);

  const revisionId = randomUUID();
  await client.query(
    `INSERT INTO knowledge_revisions(revision_id, organization_id, knowledge_id, revision_number, title, content,
        structured, language, content_hash, authority, status, valid_from, valid_until, created_by_type, created_by_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,'PENDING_REVIEW',$11,$12,'USER',$13)`,
    [revisionId, row.organization_id, row.target_id, Number(row.revision_number) + 1, title, content,
     JSON.stringify(structured ?? {}), language, hash, row.authority, validFrom, validUntil, identity.actorId],
  );

  await insertRevisionChildren(client, row.organization_id, revisionId, claims, entityLinks, evidence);

  await client.query(
    `INSERT INTO review_tasks(organization_id, target_type, target_id, revision_id, content_hash, status, workspace_id)
     VALUES ($1,'KNOWLEDGE_REVISION',$2,$3,$4,'CREATED',$5)`,
    [row.organization_id, row.target_id, revisionId, hash, row.workspace_id],
  );
  await client.query(
    `UPDATE knowledge_items SET status='PENDING_REVIEW'
      WHERE knowledge_id=$1 AND current_revision_id IS NULL`,
    [row.target_id],
  );
  await writeAuditEvent(client, identity, {
    action: 'revision.modified', targetType: 'KNOWLEDGE', targetId: String(row.target_id),
    beforeHash: String(row.content_hash), afterHash: hash,
  });

  return {
    knowledgeId: String(row.target_id),
    previousRevisionId: String(row.revision_id),
    revisionId,
    contentHash: hash,
    reviewId,
    status: 'PENDING_REVIEW',
  };
}

export interface ProposeUpdateInput {
  knowledgeId: string;
  expectedCurrentRevisionId: string | null;
  title?: string;
  content?: string;
  structured?: Record<string, unknown>;
  language?: string;
  validFrom?: string | null;
  validUntil?: string | null;
  claims?: ClaimInput[];
  entityMentions?: string[];
  evidence?: EvidenceInput[];
  reason: string;
}

export interface ProposeUpdateResult {
  knowledgeId: string;
  previousRevisionId: string;
  revisionId: string;
  contentHash: string;
  status: 'PENDING_REVIEW';
  reviewRequired: true;
}

/** Corrective revision of an existing item (08 §4.9); CAS on the current revision. */
export async function proposeUpdate(
  client: PoolClient,
  identity: Identity,
  input: ProposeUpdateInput,
  idemKey: string,
): Promise<ProposeUpdateResult> {
  const fp = fingerprint({ operation: 'propose_update', input });
  const result = await withIdempotency(client, identity, idemKey, 'propose_update', fp, async () => {
    const item = await client.query(
      `SELECT knowledge_id, organization_id, workspace_id, current_revision_id
         FROM knowledge_items WHERE knowledge_id=$1 FOR UPDATE`,
      [input.knowledgeId],
    );
    const row = item.rows[0];
    if (!row) fail('NOT_FOUND', 'knowledge item not found');
    const may = await client.query(
      `SELECT has_permission('propose', $1) OR has_permission('create', $1) AS allowed`,
      [row.workspace_id],
    );
    if (!may.rows[0]?.allowed) fail('FORBIDDEN', 'propose permission required');
    if ((row.current_revision_id ?? null) !== input.expectedCurrentRevisionId) {
      fail('STALE_REVISION', 'expected current revision mismatch');
    }
    if (!row.current_revision_id) fail('CONFLICT', 'item has no current revision');
    const baseRes = await client.query(`SELECT * FROM knowledge_revisions WHERE revision_id=$1`, [row.current_revision_id]);
    const base = baseRes.rows[0];
    if (!base || base.status !== 'APPROVED') fail('CONFLICT', 'current revision is not approved');
    if (base.key_id) fail('CONFLICT', 'sealed personal content cannot be revised yet');

    const language = input.language ?? String(base.language);
    const validFrom = input.validFrom !== undefined ? input.validFrom : base.valid_from;
    const validUntil = input.validUntil !== undefined ? input.validUntil : base.valid_until;
    const { claims, entityLinks, evidence } = await revisionContent(client, {
      workspaceId: String(row.workspace_id),
      language,
      baseRevisionId: String(base.revision_id),
      validFrom,
      validUntil,
      claims: input.claims,
      entityMentions: input.entityMentions,
      evidence: input.evidence,
    });
    const title = input.title ?? String(base.title);
    const content = input.content ?? String(base.content);
    const structured = input.structured ?? base.structured;
    const hash = contentHash({
      title, content, structured: structured ?? {}, language,
      validFrom: validFrom ?? null, validUntil: validUntil ?? null,
      claims: semanticClaims(claims), entityLinks,
    });

    const next = await client.query(
      `SELECT coalesce(max(revision_number),0)+1 AS n FROM knowledge_revisions WHERE knowledge_id=$1`,
      [row.knowledge_id],
    );
    const revisionId = randomUUID();
    await client.query(
      `INSERT INTO knowledge_revisions(revision_id, organization_id, knowledge_id, revision_number, title, content,
          structured, language, content_hash, authority, status, valid_from, valid_until,
          created_by_type, created_by_id, proposal_key)
       VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,'PENDING_REVIEW',$11,$12,$13,$14,$15)`,
      [revisionId, row.organization_id, row.knowledge_id, Number(next.rows[0].n), title, content,
       JSON.stringify(structured ?? {}), language, hash, base.authority, validFrom, validUntil,
       identity.actorType, identity.actorId, idemKey],
    );
    await insertRevisionChildren(client, row.organization_id, revisionId, claims, entityLinks, evidence);
    await client.query(
      `INSERT INTO review_tasks(organization_id, target_type, target_id, revision_id, content_hash, status, workspace_id)
       VALUES ($1,'KNOWLEDGE_REVISION',$2,$3,$4,'CREATED',$5)`,
      [row.organization_id, row.knowledge_id, revisionId, hash, row.workspace_id],
    );
    await client.query(`UPDATE knowledge_items SET status='PENDING_REVIEW', updated_at=now() WHERE knowledge_id=$1`, [row.knowledge_id]);
    await writeAuditEvent(client, identity, {
      action: 'proposal.update_created', targetType: 'KNOWLEDGE', targetId: String(row.knowledge_id),
      beforeHash: String(base.content_hash), afterHash: hash,
    });
    return {
      value: {
        knowledgeId: String(row.knowledge_id), previousRevisionId: String(base.revision_id),
        revisionId, contentHash: hash, status: 'PENDING_REVIEW' as const, reviewRequired: true as const,
      },
      status: 202,
    };
  });
  return result.value;
}

/**
 * Opens sealed fields of one row when its key is still usable. Never throws:
 * a destroyed key yields nulls with the given state marker.
 */
async function openSealed(
  client: PoolClient,
  row: { key_id: string | null; wrapped_dek: Buffer | null },
  fields: Record<string, Buffer | null>,
): Promise<{ state: 'PLAIN' | 'SEALED' | 'ERASED' | 'UNAVAILABLE'; values: Record<string, string | null> }> {
  if (!row.key_id) return { state: 'PLAIN', values: {} };
  const kms = getKms();
  const usable = await isKeyUsable(client, row.key_id);
  if (!usable) return { state: 'ERASED', values: Object.fromEntries(Object.keys(fields).map((name) => [name, null])) };
  if (!kms || !row.wrapped_dek) {
    return { state: 'UNAVAILABLE', values: Object.fromEntries(Object.keys(fields).map((name) => [name, null])) };
  }
  const values: Record<string, string | null> = {};
  for (const [name, ciphertext] of Object.entries(fields)) {
    try {
      values[name] = ciphertext
        ? openField(kms, { wrappedDek: row.wrapped_dek, keyId: row.key_id }, ciphertext, false)
        : null;
    } catch {
      values[name] = null;
    }
  }
  return { state: 'SEALED', values };
}

export async function getKnowledge(client: PoolClient, knowledgeId: string): Promise<unknown> {
  const item = await client.query(
    `SELECT knowledge_id, organization_id, workspace_id, type, status, authority, current_revision_id,
            owner_user_id, created_at, updated_at
       FROM knowledge_items WHERE knowledge_id=$1`,
    [knowledgeId],
  );
  const row = item.rows[0];
  if (!row) fail('NOT_FOUND', 'knowledge item not found');
  // Drafts and quarantined content are review material, not retrievable
  // knowledge (04 §3, 07 §2). Same answer as a missing id: no existence leak.
  if (!['APPROVED', 'STALE'].includes(String(row.status))) {
    const mayReview = await client.query(`SELECT has_permission('review', $1) AS allowed`, [row.workspace_id]);
    if (!mayReview.rows[0]?.allowed) fail('NOT_FOUND', 'knowledge item not found');
  }
  const revisionId = row.current_revision_id;
  let revision = null;
  if (revisionId) {
    const rev = await client.query(
      `SELECT revision_id, revision_number, title, content, structured, language, content_hash,
              status, verification_state, recorded_at, superseded_at, last_verified_at,
              valid_from, valid_until, content_ciphertext, structured_ciphertext, wrapped_dek, key_id
         FROM knowledge_revisions WHERE revision_id=$1`,
      [revisionId],
    );
    revision = rev.rows[0] ?? null;
    if (revision) {
      const opened = await openSealed(client, revision, {
        content: revision.content_ciphertext, structured: revision.structured_ciphertext,
      });
      if (opened.state !== 'PLAIN') {
        revision.content = opened.values.content;
        revision.structured = opened.values.structured ? JSON.parse(opened.values.structured) : null;
        revision.contentState = opened.state;
      }
      delete revision.content_ciphertext;
      delete revision.structured_ciphertext;
      delete revision.wrapped_dek;
    }
  }
  const claims = await client.query(
    `SELECT c.* FROM knowledge_claims c JOIN knowledge_revisions r ON r.revision_id=c.revision_id
      WHERE r.knowledge_id=$1 AND r.status='APPROVED'`,
    [knowledgeId],
  );
  const evidence = await client.query(
    `SELECT e.evidence_id, e.source_revision_id, e.locator, e.quote, e.status,
            e.status = 'ACTIVE' AS authoritative, s.source_id,
            s.title AS source_title, s.url, e.quote_ciphertext, e.wrapped_dek, e.key_id
       FROM knowledge_evidence e
       JOIN knowledge_revisions r ON r.revision_id=e.revision_id
       LEFT JOIN source_revisions sr ON sr.source_revision_id=e.source_revision_id
       LEFT JOIN sources s ON s.source_id=sr.source_id
      WHERE r.knowledge_id=$1 AND r.status='APPROVED' AND e.status IN ('ACTIVE','REQUIRES_VERIFICATION')`,
    [knowledgeId],
  );
  for (const evidenceRow of evidence.rows) {
    const opened = await openSealed(client, evidenceRow, { quote: evidenceRow.quote_ciphertext });
    if (opened.state !== 'PLAIN') evidenceRow.quote = opened.values.quote;
    delete evidenceRow.quote_ciphertext;
    delete evidenceRow.wrapped_dek;
    delete evidenceRow.key_id;
  }
  const conflicts = revisionId ? await client.query(
    `SELECT conflict_id, kind, status FROM conflicts
      WHERE organization_id=$1 AND $2 = ANY(involved_revision_ids) AND status='OPEN'`,
    [row.organization_id, revisionId],
  ) : { rows: [] };
  return {
    ...row,
    revision,
    claims: claims.rows,
    evidence: evidence.rows,
    conflicts: conflicts.rows,
  };
}

export async function listRevisions(client: PoolClient, knowledgeId: string): Promise<unknown[]> {
  const result = await client.query(
    `SELECT revision_id, revision_number, title, content_hash, status, recorded_at, superseded_at, created_by_id
       FROM knowledge_revisions WHERE knowledge_id=$1 ORDER BY revision_number`,
    [knowledgeId],
  );
  if (result.rowCount === 0) {
    const exists = await client.query('SELECT 1 FROM knowledge_items WHERE knowledge_id=$1', [knowledgeId]);
    if (exists.rowCount === 0) fail('NOT_FOUND', 'knowledge item not found');
  }
  return result.rows;
}

export interface SearchInput {
  query: string;
  workspaceId?: string;
  types?: string[];
  statuses?: string[];
  asOfValid?: string;
  limit?: number;
}

const SEARCH_SEPARATOR = /[^\p{L}\p{N}]+/u;

/**
 * doc_tsv is generated with each document's own language, so the query is
 * parsed with every supported regconfig and matched against any of them.
 * 'simple' is the no-stemming fallback for unknown languages.
 */
const SEARCH_REGCONFIGS = ['english', 'spanish', 'french', 'german', 'portuguese', 'simple'] as const;
const SEARCH_QUERY_COLUMNS = SEARCH_REGCONFIGS
  .map((lang) => `plainto_tsquery('${lang}', $1) AS q_${lang}`).join(', ');
const SEARCH_MATCH = SEARCH_REGCONFIGS.map((lang) => `r.doc_tsv @@ q.q_${lang}`).join(' OR ');
const SEARCH_RANK = SEARCH_REGCONFIGS.map((lang) => `ts_rank_cd(r.doc_tsv, q.q_${lang})`).join(', ');

function searchTerms(query: string): string[] {
  return [...new Set(
    query.toLowerCase().normalize('NFC').split(SEARCH_SEPARATOR).filter((term) => term.length > 0),
  )];
}

/**
 * Personal content is sealed at rest, so its generated doc_tsv only indexes the
 * title and the tombstone marker. For the owner -- the only actor RLS lets read
 * those rows -- decrypt the candidate revisions and match the query against the
 * plaintext in memory. Ciphertext columns never leave this function.
 */
async function personalPlaintextMatches(
  client: PoolClient,
  input: SearchInput,
  statuses: string[],
  asOf: string,
  orgId: string,
): Promise<Map<string, Record<string, any>>> {
  const rows = await client.query(
    `SELECT k.knowledge_id, k.type, k.status, k.authority, k.workspace_id,
            r.revision_id, r.title, r.content, r.structured, r.language, r.content_hash,
            r.verification_state, r.last_verified_at, r.valid_from, r.valid_until, r.recorded_at,
            r.content_ciphertext, r.structured_ciphertext, r.wrapped_dek, r.key_id
       FROM knowledge_items k
       JOIN knowledge_revisions r ON r.revision_id = k.current_revision_id
      WHERE k.organization_id = $1
        AND k.status::text = ANY($2::text[])
        AND ($3::uuid IS NULL OR k.workspace_id = $3::uuid)
        AND ($4::text[] IS NULL OR k.type::text = ANY($4::text[]))
        AND (r.valid_from IS NULL OR r.valid_from <= $5::timestamptz)
        AND (r.valid_until IS NULL OR r.valid_until > $5::timestamptz)
        AND is_personal_workspace(k.workspace_id)`,
    [orgId, statuses, input.workspaceId ?? null, input.types ?? null, asOf],
  );
  const terms = searchTerms(input.query);
  const matches = new Map<string, Record<string, any>>();
  for (const row of rows.rows) {
    const opened = await openSealed(client, row, {
      content: row.content_ciphertext,
      structured: row.structured_ciphertext,
    });
    const content = opened.state === 'PLAIN' ? String(row.content ?? '') : (opened.values.content ?? '');
    const structured = opened.state === 'PLAIN'
      ? (row.structured === null ? '' : JSON.stringify(row.structured))
      : (opened.values.structured ?? '');
    const haystack = `${row.title} ${content} ${structured}`.toLowerCase().normalize('NFC');
    if (!terms.every((term) => haystack.includes(term))) continue;
    delete row.content_ciphertext;
    delete row.structured_ciphertext;
    delete row.wrapped_dek;
    delete row.key_id;
    matches.set(String(row.revision_id), {
      ...row,
      content,
      structured: structured ? JSON.parse(structured) : null,
      relevance: terms.filter((term) => haystack.includes(term)).length / terms.length,
    });
  }
  return matches;
}

export async function search(client: PoolClient, identity: Identity, input: SearchInput): Promise<unknown> {
  await primeAclCache(client);
  const org = await client.query('SELECT current_org_id() AS org');
  const orgId = String(org.rows[0].org);
  const limit = Math.min(Math.max(input.limit ?? 20, 1), 100);
  const asOf = input.asOfValid ?? new Date().toISOString();
  // The full-text candidate set is materialized first so the GIN index drives
  // the scan; ACL predicates (RLS) then run on candidates only, not on every item.
  const result = await client.query(
    `WITH q AS MATERIALIZED (SELECT ${SEARCH_QUERY_COLUMNS}),
     fts AS MATERIALIZED (
       SELECT r.revision_id, r.recorded_at,
              GREATEST(${SEARCH_RANK}) AS relevance
         FROM knowledge_revisions r, q
        WHERE (${SEARCH_MATCH})
          AND (r.valid_from IS NULL OR r.valid_from <= $6::timestamptz)
          AND (r.valid_until IS NULL OR r.valid_until > $6::timestamptz)
     )
     SELECT k.knowledge_id, k.type, k.status, k.authority, k.workspace_id,
            r.revision_id, r.title, r.content, r.content_hash, r.language,
            r.verification_state, r.last_verified_at, r.valid_from, r.valid_until,
            fts.relevance
       FROM fts
       JOIN knowledge_items k ON k.current_revision_id = fts.revision_id
       JOIN knowledge_revisions r ON r.revision_id = fts.revision_id
      WHERE k.organization_id=$2
        AND k.status::text = ANY($3::text[])
        AND ($4::uuid IS NULL OR k.workspace_id=$4::uuid)
        AND ($5::text[] IS NULL OR k.type::text = ANY($5::text[]))
      ORDER BY fts.relevance DESC, fts.recorded_at DESC
      LIMIT $7`,
    [input.query, orgId, input.statuses ?? ['APPROVED', 'STALE'], input.workspaceId ?? null,
     input.types ?? null, asOf, limit],
  );
  const personal = await personalPlaintextMatches(
    client, input, input.statuses ?? ['APPROVED', 'STALE'], asOf, orgId,
  );
  const merged: Record<string, any>[] = [];
  const seen = new Set<string>();
  for (const row of result.rows) {
    const revisionId = String(row.revision_id);
    const decrypted = personal.get(revisionId);
    merged.push(decrypted ? { ...row, content: decrypted.content, structured: decrypted.structured } : row);
    seen.add(revisionId);
  }
  merged.push(
    ...[...personal.entries()]
      .filter(([revisionId]) => !seen.has(revisionId))
      .map(([, row]) => row)
      .sort((a, b) => (b.relevance - a.relevance)
        || (new Date(b.recorded_at).getTime() - new Date(a.recorded_at).getTime())),
  );
  const results = merged.slice(0, limit);
  const evidence = await client.query(
    `SELECT e.revision_id, e.source_revision_id, e.locator, e.quote, e.status,
            e.status = 'ACTIVE' AS authoritative, s.title AS source_title
       FROM knowledge_evidence e
       JOIN source_revisions sr ON sr.source_revision_id=e.source_revision_id
       JOIN sources s ON s.source_id=sr.source_id
      WHERE e.revision_id = ANY($1::uuid[]) AND e.status IN ('ACTIVE','REQUIRES_VERIFICATION')`,
    [results.map((row) => row.revision_id)],
  );
  const byRevision = new Map<string, unknown[]>();
  for (const row of evidence.rows) {
    const list = byRevision.get(String(row.revision_id)) ?? [];
    list.push(row);
    byRevision.set(String(row.revision_id), list);
  }
  return {
    results: results.map((row) => ({ ...row, evidence: byRevision.get(String(row.revision_id)) ?? [] })),
    meta: { queryId: identity.requestId, asOfValid: asOf, resultCount: results.length },
  };
}
