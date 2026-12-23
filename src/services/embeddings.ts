import { createHash, randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { Identity } from '../db.js';
import { fail } from '../errors.js';

export interface EmbeddingProvider {
  readonly id: string;
  readonly model: string;
  readonly dimensions: number;
  embed(texts: string[]): Promise<number[][]>;
}

/** No provider configured: lexical retrieval still works (OPS-015). */
export class DisabledEmbeddingProvider implements EmbeddingProvider {
  readonly id = 'disabled';
  readonly model = 'none';
  readonly dimensions = 0;
  async embed(_texts: string[]): Promise<number[][]> {
    fail('PROVIDER_UNAVAILABLE', 'no embedding provider is configured');
  }
}

/**
 * Deterministic, dependency-free provider for development and tests: hashes
 * tokens into a fixed-size bag-of-words vector. It is NOT a semantic model;
 * it exists to exercise the pipeline and isolation, never quality claims.
 */
export class DeterministicEmbeddingProvider implements EmbeddingProvider {
  readonly id = 'deterministic';
  readonly model = 'deterministic-1536-v1';
  readonly dimensions = 1536;

  async embed(texts: string[]): Promise<number[][]> {
    return texts.map((text) => {
      const vector = new Array<number>(this.dimensions).fill(0);
      for (const token of text.toLowerCase().split(/\W+/).filter(Boolean)) {
        const digest = createHash('sha256').update(token).digest();
        const index = digest.readUInt32BE(0) % this.dimensions;
        vector[index] = (vector[index] ?? 0) + 1;
      }
      const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0)) || 1;
      return vector.map((value) => value / norm);
    });
  }
}

/** Deterministic provider only when explicitly configured; never a default. */
export function embeddingProviderFromEnv(env: NodeJS.ProcessEnv = process.env): EmbeddingProvider {
  return env.EMBEDDING_PROVIDER === 'deterministic'
    ? new DeterministicEmbeddingProvider()
    : new DisabledEmbeddingProvider();
}

const toVectorLiteral = (vector: number[]): string => `[${vector.join(',')}]`;

export async function storeEmbedding(
  client: PoolClient,
  identity: Identity,
  input: { revisionId: string; workspaceId: string; model: string; vector: number[] },
): Promise<{ embeddingId: string }> {
  // The worker (SERVICE) may materialize derived embeddings; humans need curate.
  if (identity.actorType !== 'SERVICE') {
    const allowed = await client.query(`SELECT has_permission('curate', $1) AS allowed`, [input.workspaceId]);
    if (!allowed.rows[0]?.allowed) fail('FORBIDDEN', 'curate permission required');
  }
  const result = await client.query(
    `INSERT INTO knowledge_embeddings(embedding_id, organization_id, workspace_id, revision_id, model, embedding)
     VALUES ($1,$2,$3,$4,$5,$6::vector)
     ON CONFLICT (revision_id, model) DO UPDATE SET embedding=EXCLUDED.embedding, created_at=now()
     RETURNING embedding_id`,
    [randomUUID(), identity.organizationId, input.workspaceId, input.revisionId, input.model, toVectorLiteral(input.vector)],
  );
  return { embeddingId: String(result.rows[0].embedding_id) };
}

export interface SemanticSearchInput {
  queryVector: number[];
  model: string;
  workspaceId?: string;
  statuses?: string[];
  limit?: number;
}

/**
 * Exact nearest-neighbour scan over the authorized set only: RLS filters
 * embeddings, revisions and items before ORDER BY/LIMIT, so an unauthorized
 * vector can never influence results or counts (07 §10.3, ADR-008).
 */
export async function semanticSearch(client: PoolClient, identity: Identity, input: SemanticSearchInput): Promise<unknown> {
  const limit = Math.min(Math.max(input.limit ?? 20, 1), 100);
  const org = await client.query('SELECT current_org_id() AS org');
  const result = await client.query(
    `SELECT k.knowledge_id, k.type, k.status, k.authority, k.workspace_id,
            r.revision_id, r.title, r.content, r.content_hash, r.language,
            1 - (e.embedding <=> $1::vector) AS similarity
       FROM knowledge_embeddings e
       JOIN knowledge_revisions r ON r.revision_id = e.revision_id
       JOIN knowledge_items k ON k.current_revision_id = r.revision_id
      WHERE e.model = $2
        AND k.organization_id = $3
        AND k.status::text = ANY($4::text[])
        AND ($5::uuid IS NULL OR k.workspace_id = $5::uuid)
      ORDER BY e.embedding <=> $1::vector
      LIMIT $6`,
    [toVectorLiteral(input.queryVector), input.model, String(org.rows[0].org),
     input.statuses ?? ['APPROVED', 'STALE'], input.workspaceId ?? null, limit],
  );
  return {
    results: result.rows,
    meta: { queryId: identity.requestId, model: input.model, resultCount: result.rowCount },
  };
}
