import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { Identity } from '../db.js';
import { fail } from '../errors.js';
import { contentHash, fingerprint } from '../hash.js';
import { withIdempotency } from '../idempotency.js';
import type { ClaimInput, EvidenceInput, ProposalInput } from '../types.js';
import { requireResolved } from './entities.js';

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

async function buildClaims(
  client: PoolClient,
  input: ProposalInput,
): Promise<{ claims: BuiltClaim[]; entityLinks: { entityId: string; role: string; ordinal: number }[] }> {
  const language = input.language ?? 'en';
  const claims: BuiltClaim[] = [];
  const entityLinks: { entityId: string; role: string; ordinal: number }[] = [];
  let ordinal = 0;

  for (const claim of input.claims ?? []) {
    const subject = await requireResolved(client, claim.subjectAlias, 'claims.subjectAlias', language, input.workspaceId);
    let objectEntityId: string | null = null;
    if (claim.objectKind === 'ENTITY') {
      if (!claim.objectAlias) fail('VALIDATION_ERROR', 'objectAlias required', { fieldErrors: [{ field: 'claims.objectAlias', code: 'alias_unresolved' }] });
      objectEntityId = await requireResolved(client, claim.objectAlias, 'claims.objectAlias', language, input.workspaceId);
    }
    const built: BuiltClaim = {
      claimId: randomUUID(),
      subjectEntityId: subject,
      predicate: /^[a-z_]{2,60}$/.test(claim.predicate) ? claim.predicate : 'unclassified',
      objectKind: claim.objectKind,
      objectEntityId,
      objectLiteral: claim.objectLiteral ?? null,
      qualifiers: claim.qualifiers ?? {},
      polarity: claim.polarity ?? 'ASSERT',
      assertionMode: claim.assertionMode ?? 'FACTUAL',
      validFrom: claim.validFrom ?? input.validFrom ?? null,
      validUntil: claim.validUntil ?? input.validUntil ?? null,
    };
    claims.push(built);
    entityLinks.push({ entityId: subject, role: 'SUBJECT', ordinal: ordinal++ });
    if (objectEntityId) entityLinks.push({ entityId: objectEntityId, role: 'OBJECT', ordinal: ordinal++ });
  }

  for (const alias of input.entityMentions ?? []) {
    const resolved = await requireResolved(client, alias, 'entityMentions', language, input.workspaceId);
    if (!entityLinks.some((link) => link.entityId === resolved)) {
      entityLinks.push({ entityId: resolved, role: 'MENTIONED', ordinal: ordinal++ });
    }
  }
  return { claims, entityLinks };
}

export interface ProposalResult {
  knowledgeId: string;
  revisionId: string;
  contentHash: string;
  status: 'PENDING_REVIEW';
  reviewRequired: true;
}

export async function createProposal(
  client: PoolClient,
  identity: Identity,
  input: ProposalInput,
  idemKey: string,
): Promise<{ value: ProposalResult; status: number; replayed: boolean }> {
  const access = await client.query(
    `SELECT w.kind, has_permission('propose', w.workspace_id) OR has_permission('create', w.workspace_id) AS may_propose
       FROM workspaces w WHERE w.workspace_id=$1 AND can_read_workspace(w.workspace_id)`,
    [input.workspaceId],
  );
  if (access.rowCount === 0) fail('NOT_FOUND', 'workspace not found');
  if (!access.rows[0].may_propose) fail('FORBIDDEN', 'propose permission required');
  // Personal-scope rows are only visible to their owner (RLS requires the column to match).
  const ownerUserId = access.rows[0].kind === 'PERSONAL' ? identity.actorId : null;

  const { claims, entityLinks } = await buildClaims(client, input);
  const language = input.language ?? 'en';
  // Canonical content is semantic only: generated row ids must never enter the hash.
  const hash = contentHash({
    title: input.title,
    content: input.content,
    structured: input.structured ?? {},
    language,
    validFrom: input.validFrom ?? null,
    validUntil: input.validUntil ?? null,
    claims: claims.map(({ claimId: _claimId, ...semantic }) => semantic),
    entityLinks,
  });
  const fp = fingerprint({ operation: 'propose_knowledge', input, contentHash: hash });

  return withIdempotency(client, identity, idemKey, 'propose_knowledge', fp, async () => {
    const evidence = input.evidence ?? [];
    if (['FACT', 'DECISION', 'PLAYBOOK'].includes(input.type) && evidence.length === 0) {
      fail('VALIDATION_ERROR', 'evidence required', { fieldErrors: [{ field: 'evidence', code: 'missing_evidence' }] });
    }
    for (const item of evidence) {
      const exists = await client.query('SELECT 1 FROM source_revisions WHERE source_revision_id=$1', [item.sourceRevisionId]);
      if (exists.rowCount === 0) {
        fail('VALIDATION_ERROR', 'unknown source revision', { fieldErrors: [{ field: 'evidence.sourceRevisionId', code: 'evidence_quote_mismatch' }] });
      }
    }

    const itemResult = await client.query(
      `INSERT INTO knowledge_items(organization_id, workspace_id, type, status, authority,
          created_by_type, created_by_id, owner_user_id)
       VALUES ($1,$2,$3,'PENDING_REVIEW','UNVERIFIED_MANUAL',$4,$5,$6) RETURNING knowledge_id`,
      [identity.organizationId, input.workspaceId, input.type, identity.actorType, identity.actorId, ownerUserId],
    );
    const knowledgeId = String(itemResult.rows[0].knowledge_id);

    // No RETURNING: the SELECT policy cannot see a revision that was not
    // committed yet, and RETURNING is filtered through it.
    const revisionId = randomUUID();
    await client.query(
      `INSERT INTO knowledge_revisions(revision_id, organization_id, knowledge_id, revision_number, title, content,
          structured, language, content_hash, authority, status, valid_from, valid_until,
          created_by_type, created_by_id, proposal_key)
       VALUES ($1,$2,$3,1,$4,$5,$6::jsonb,$7,$8,'UNVERIFIED_MANUAL','PENDING_REVIEW',$9,$10,$11,$12,$13)`,
      [revisionId, identity.organizationId, knowledgeId, input.title, input.content, JSON.stringify(input.structured ?? {}),
       language, hash, input.validFrom ?? null, input.validUntil ?? null, identity.actorType, identity.actorId, idemKey],
    );

    for (const claim of claims) {
      await client.query(
        `INSERT INTO knowledge_claims(claim_id, organization_id, revision_id, subject_entity_id, predicate,
            object_kind, object_entity_id, object_literal, qualifiers, polarity, assertion_mode,
            valid_from, valid_until)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10,$11,$12,$13)`,
        [claim.claimId, identity.organizationId, revisionId, claim.subjectEntityId, claim.predicate,
         claim.objectKind, claim.objectEntityId, JSON.stringify(claim.objectLiteral), JSON.stringify(claim.qualifiers),
         claim.polarity, claim.assertionMode, claim.validFrom, claim.validUntil],
      );
    }
    for (const link of entityLinks) {
      await client.query(
        `INSERT INTO knowledge_entity_links(organization_id, revision_id, entity_id, role, ordinal)
         VALUES ($1,$2,$3,$4,$5)`,
        [identity.organizationId, revisionId, link.entityId, link.role, link.ordinal],
      );
    }
    for (const item of evidence) {
      await client.query(
        `INSERT INTO knowledge_evidence(organization_id, revision_id, source_revision_id, locator,
            quote, quote_hash, extraction_method, status)
         VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7,'ACTIVE')`,
        [identity.organizationId, revisionId, item.sourceRevisionId, JSON.stringify(item.locator), item.quote,
         fingerprint(item.quote), item.extractionMethod ?? 'HUMAN'],
      );
    }
    await client.query(
      `INSERT INTO review_tasks(organization_id, target_type, target_id, revision_id, content_hash, status, workspace_id)
       VALUES ($1,'KNOWLEDGE_REVISION',$2,$3,$4,'CREATED',$5)`,
      [identity.organizationId, knowledgeId, revisionId, hash, input.workspaceId],
    );
    await client.query(
      `INSERT INTO audit_events(organization_id, actor_type, actor_id, action, target_type, target_id, after_hash, request_id)
       VALUES ($1,$2,$3,'proposal.created','KNOWLEDGE',$4,$5,$6)`,
      [identity.organizationId, identity.actorType, identity.actorId, knowledgeId, hash, identity.requestId],
    );
    return {
      value: { knowledgeId, revisionId, contentHash: hash, status: 'PENDING_REVIEW', reviewRequired: true },
      status: 202,
    };
  });
}

export async function getKnowledge(client: PoolClient, knowledgeId: string): Promise<unknown> {
  const item = await client.query(
    `SELECT knowledge_id, organization_id, workspace_id, type, status, authority, current_revision_id,
            created_at, updated_at
       FROM knowledge_items WHERE knowledge_id=$1`,
    [knowledgeId],
  );
  const row = item.rows[0];
  if (!row) fail('NOT_FOUND', 'knowledge item not found');
  const revisionId = row.current_revision_id;
  let revision = null;
  if (revisionId) {
    const rev = await client.query(
      `SELECT revision_id, revision_number, title, content, structured, language, content_hash,
              status, verification_state, recorded_at, superseded_at, last_verified_at,
              valid_from, valid_until
         FROM knowledge_revisions WHERE revision_id=$1`,
      [revisionId],
    );
    revision = rev.rows[0] ?? null;
  }
  const claims = await client.query(
    `SELECT c.* FROM knowledge_claims c JOIN knowledge_revisions r ON r.revision_id=c.revision_id
      WHERE r.knowledge_id=$1 AND r.status='APPROVED'`,
    [knowledgeId],
  );
  const evidence = await client.query(
    `SELECT e.evidence_id, e.source_revision_id, e.locator, e.quote, e.status, s.source_id, s.title AS source_title, s.url
       FROM knowledge_evidence e
       JOIN knowledge_revisions r ON r.revision_id=e.revision_id
       LEFT JOIN source_revisions sr ON sr.source_revision_id=e.source_revision_id
       LEFT JOIN sources s ON s.source_id=sr.source_id
      WHERE r.knowledge_id=$1 AND r.status='APPROVED' AND e.status='ACTIVE'`,
    [knowledgeId],
  );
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

export async function search(client: PoolClient, identity: Identity, input: SearchInput): Promise<unknown> {
  const org = await client.query('SELECT current_org_id() AS org');
  const orgId = String(org.rows[0].org);
  const limit = Math.min(Math.max(input.limit ?? 20, 1), 100);
  const asOf = input.asOfValid ?? new Date().toISOString();
  const lang = 'english';
  const result = await client.query(
    `SELECT k.knowledge_id, k.type, k.status, k.authority, k.workspace_id,
            r.revision_id, r.title, r.content, r.content_hash, r.language,
            r.verification_state, r.last_verified_at, r.valid_from, r.valid_until,
            ts_rank_cd(to_tsvector(language_to_regconfig(r.language), r.title || ' ' || r.content),
                       plainto_tsquery($1::regconfig, $2)) AS relevance
       FROM knowledge_items k
       JOIN knowledge_revisions r ON r.revision_id=k.current_revision_id
      WHERE k.organization_id=$3
        AND k.status::text = ANY($4::text[])
        AND ($5::uuid IS NULL OR k.workspace_id=$5::uuid)
        AND ($6::text[] IS NULL OR k.type::text = ANY($6::text[]))
        AND to_tsvector(language_to_regconfig(r.language), r.title || ' ' || r.content)
            @@ plainto_tsquery($1::regconfig, $2)
        AND (r.valid_from IS NULL OR r.valid_from <= $7::timestamptz)
        AND (r.valid_until IS NULL OR r.valid_until > $7::timestamptz)
      ORDER BY relevance DESC, r.recorded_at DESC
      LIMIT $8`,
    [lang, input.query, orgId, input.statuses ?? ['APPROVED', 'STALE'], input.workspaceId ?? null,
     input.types ?? null, asOf, limit],
  );
  const results = result.rows;
  const evidence = await client.query(
    `SELECT e.revision_id, e.source_revision_id, e.locator, e.quote, e.status, s.title AS source_title
       FROM knowledge_evidence e
       JOIN source_revisions sr ON sr.source_revision_id=e.source_revision_id
       JOIN sources s ON s.source_id=sr.source_id
      WHERE e.revision_id = ANY($1::uuid[]) AND e.status='ACTIVE'`,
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
