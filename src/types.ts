export type ActorType = 'USER' | 'AGENT' | 'SERVICE' | 'SYSTEM';
export type KnowledgeType = 'FACT' | 'NOTE' | 'PLAYBOOK' | 'DECISION';
export type KnowledgeStatus = 'PROPOSED' | 'PENDING_REVIEW' | 'APPROVED' | 'STALE' | 'SUPERSEDED' | 'REJECTED' | 'QUARANTINED';

export interface ClaimInput {
  subjectAlias: string;
  predicate: string;
  objectKind: 'ENTITY' | 'NUMBER' | 'STRING' | 'DATE' | 'BOOLEAN' | 'DATETIME';
  objectAlias?: string;
  objectLiteral?: Record<string, unknown>;
  polarity?: 'ASSERT' | 'DENY';
  assertionMode?: 'FACTUAL' | 'HYPOTHETICAL' | 'NEGATED_REPORT';
  qualifiers?: Record<string, unknown>;
  validFrom?: string | null;
  validUntil?: string | null;
}

export interface EvidenceInput {
  sourceRevisionId: string;
  locator: Record<string, unknown>;
  quote: string;
  extractionMethod?: 'HUMAN' | 'CONNECTOR' | 'RULE' | 'LLM';
}

export interface ProposalInput {
  workspaceId: string;
  type: KnowledgeType;
  title: string;
  content: string;
  structured?: Record<string, unknown>;
  language?: string;
  validFrom?: string | null;
  validUntil?: string | null;
  claims?: ClaimInput[];
  evidence?: EvidenceInput[];
  entityMentions?: string[];
  extractionConfidence?: number;
}
