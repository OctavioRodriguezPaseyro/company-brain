import { z } from 'zod';
import { normalizeText, type Passage } from '../text.js';

export const PIPELINE_VERSION = 'PHASE2-v1';

/**
 * What a model adapter may return: only structured candidate JSON.
 * It never carries ids, permissions, hashes or decisions.
 */
export const candidateSchema = z.object({
  type: z.enum(['FACT', 'NOTE', 'PLAYBOOK', 'DECISION']),
  title: z.string().min(1).max(500),
  content: z.string().min(1).max(100_000),
  claims: z.array(z.object({
    subjectAlias: z.string().min(1),
    predicate: z.string().regex(/^[a-z_]{2,60}$/),
    objectKind: z.enum(['ENTITY', 'NUMBER', 'STRING', 'DATE', 'BOOLEAN', 'DATETIME']),
    objectAlias: z.string().optional(),
    objectLiteral: z.record(z.string(), z.unknown()).optional(),
  })).default([]),
  evidence: z.array(z.object({
    passageId: z.string().min(1),
    quote: z.string().min(1),
  })).min(1),
});
export type Candidate = z.infer<typeof candidateSchema>;

export interface ExtractionInput {
  sourceRevisionId: string;
  passages: Passage[];
  language: string;
}

/** Provider-agnostic: any model or rule engine behind the same contract. */
export interface ExtractionProvider {
  readonly id: string;
  extract(input: ExtractionInput): Promise<unknown[]>;
}

/** No-provider mode: sources stay parsed but unproposed (OPS-015). */
export class DisabledExtractionProvider implements ExtractionProvider {
  readonly id = 'disabled';
  async extract(_input: ExtractionInput): Promise<unknown[]> {
    return [];
  }
}

export interface FieldError {
  field: string;
  code: string;
}

export interface CandidateValidation {
  ok: boolean;
  candidate?: Candidate;
  errors: FieldError[];
}

/** Schema validation plus verbatim quote verification against passages. */
export function validateCandidate(raw: unknown, passages: Passage[]): CandidateValidation {
  const parsed = candidateSchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, errors: parsed.error.issues.map((issue) => ({ field: issue.path.join('.'), code: 'invalid_value' })) };
  }
  const candidate = parsed.data;
  const errors: FieldError[] = [];
  candidate.claims.forEach((claim, index) => {
    if (claim.objectKind === 'ENTITY' && !claim.objectAlias) {
      errors.push({ field: `claims.${index}.objectAlias`, code: 'alias_unresolved' });
    }
  });
  candidate.evidence.forEach((item, index) => {
    const passage = passages.find((p) => p.passageId === item.passageId);
    if (!passage) {
      errors.push({ field: `evidence.${index}.passageId`, code: 'locator_unresolved' });
      return;
    }
    if (!passage.text.includes(normalizeText(item.quote))) {
      errors.push({ field: `evidence.${index}.quote`, code: 'evidence_quote_mismatch' });
    }
  });
  return errors.length ? { ok: false, errors } : { ok: true, candidate, errors: [] };
}
