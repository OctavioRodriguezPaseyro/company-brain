# 02 — Domain model

## 1. Modeling rules

1. A concept that must be referenced, resolved, merged or reasoned about is an **entity**, not a string inside a knowledge item.
2. A statement that must participate in contradiction detection is a **claim**, not an unconstrained paragraph.
3. Anything that must be approved is content-bound: it has a canonical hash and an applicable review.
4. Anything that must be historically accurate has valid time and transaction time.
5. Anything inferred by a model begins as a proposal with provenance, never as approved state.
6. Every domain object belongs to exactly one organization; most belong to a workspace.

## 2. Identity and naming

| Object | Identity | Immutable? |
|---|---|---|
| Organization | `organization_id` (UUIDv7) | Identity immutable; attributes mutable |
| User | `user_id` | Identity immutable; profile mutable |
| Workspace | `workspace_id` | Identity immutable; kind/visibility constrained |
| Source | `source_id` | Identity immutable; metadata mutable |
| Source revision | `source_revision_id` | Fully immutable |
| Entity | `entity_id` | Identity immutable; status/labels mutable |
| Alias | `entity_alias_id` | Identity immutable; status mutable |
| Knowledge item | `knowledge_id` | Identity immutable; state mutable |
| Knowledge revision | `revision_id` | Fully immutable |
| Claim | `claim_id` | Immutable (created with revision) |
| Evidence | `evidence_id` | Identity immutable; status mutable; never deleted |
| Relationship | `relationship_id` | Identity immutable; status mutable |
| Review | `review_id` | Fully immutable |
| Verification run | `verification_run_id` | Fully immutable |
| Conflict | `conflict_id` | Identity immutable; status mutable |

## 3. Organization, users, workspaces

### 3.1 Organization

The hard tenant boundary. Every canonical table carries `organization_id`. Cross-organization references are prohibited by foreign keys where expressible and by RLS everywhere else.

### 3.2 User

A human identity within an organization. A user has one organization-level role and zero or more workspace-level roles. Users can be deactivated; deactivation revokes sessions and grants.

### 3.3 Workspace

| Kind | Meaning | Visibility | Owner |
|---|---|---|---|
| `GLOBAL` | Organization-wide knowledge | `ORGANIZATION` | Organization |
| `PROJECT` | Project-scoped knowledge | `WORKSPACE` or `ORGANIZATION` | Workspace |
| `PERSONAL` | Private employee knowledge | `PRIVATE` | Single user |

Rules:

- `PERSONAL` workspaces MUST have exactly one `owner_user_id`.
- A `PERSONAL` workspace can never be made `GLOBAL`; knowledge must be explicitly proposed into a shared workspace.
- Workspace visibility changes require an organization administrator and emit an audit event.
- A knowledge item's workspace is fixed at creation. Moving knowledge between workspaces requires a new item and a `SUPERSEDES` relationship, preserving the original.

### 3.4 Private-to-shared transition

`PRIVATE → SHARING_PROPOSED → APPROVED_SHARED`.

- Only the personal workspace owner MAY initiate `SHARING_PROPOSED`.
- An agent with personal-workspace access MUST NOT initiate this transition.
- Approval requires a reviewer who is not the owner (default; see `OQ-005` for exceptional self-approval).
- The shared copy is a **new knowledge item** in the target workspace, linked by `DERIVED_FROM` to the private original. The private original remains private.
- Revocation: `APPROVED_SHARED → ACCESS_REVOKED` marks the shared copy `SUPERSEDED` and removes it from retrieval; the private original is unaffected.

## 4. Sources and source revisions

### 4.1 Source

A durable origin: a website, a document, a conversation channel, a business application record set, or a manual author.

Fields include: `source_id`, `organization_id`, `workspace_id`, `integration_id` (nullable), `kind`, `external_ref` (stable identifier at the origin), `title`, `url` (nullable), `default_authority`, `metadata`, `status` (`ACTIVE`, `DISCONTINUED`, `DELETED_AT_SOURCE`), lifecycle timestamps.

### 4.2 Source revision

An immutable snapshot: `source_revision_id`, `source_id`, `revision_number`, `raw_content_hash`, `normalization_version`, `raw_locator` (object storage URI, or inline for MVP manual/text), `mime_type`, `byte_size`, `extracted_text_hash`, `fetched_at`, `valid_at_source`, `status` (`CURRENT`, `SUPERSEDED`, `FAILED`).

- Raw content is content-addressed by hash. Byte-identical refetches produce no new revision.
- A new raw hash creates a new revision and marks the previous `SUPERSEDED`.
- Historical revisions are never deleted by synchronization.
- A source that disappears is marked `DELETED_AT_SOURCE`; its revisions and all evidence remain.

## 5. Entities

### 5.1 Purpose

Entities provide canonical endpoints for claims, relationships and retrieval. A knowledge item can say "Enterprise customer"; an entity is the stable object that this phrase refers to across all revisions, sources and languages.

### 5.2 Entity types (closed vocabulary, extensible by migration)

`PERSON`, `TEAM`, `PRODUCT`, `CUSTOMER_SEGMENT`, `POLICY`, `SYSTEM`, `PROJECT`, `LOCATION`, `PROCESS`, `CONCEPT`, `VENDOR`.

### 5.3 Entity record

- `entity_id`, `organization_id`, `workspace_id`
- `type`, `canonical_name`, `description`
- `status`: `ACTIVE`, `AMBIGUOUS`, `MERGED`, `SPLIT`, `ARCHIVED`
- `provenance`: creating source revision / human declaration
- `created_by_type`, `created_by_id`, timestamps
- `merged_into_id` (nullable), `split_into_id` (nullable)

### 5.4 Aliases

`entity_alias` records: `alias`, `alias_type` (`NAME`, `EMAIL`, `HANDLE`, `ACRONYM`, `TRANSLATION`, `EXTERNAL_ID`), `language`, `status` (`ACTIVE`, `REJECTED`), source provenance, confidence metadata.

Rules:

- An `ACTIVE` alias resolves to exactly one entity within an organization.
- The same alias string MAY exist on multiple entities only when each is scoped to a different workspace **and** the resolver has workspace context; otherwise it is ambiguous.
- Alias removal is a status change, not a delete.

### 5.5 Alias resolution algorithm (normative pseudocode)

```
resolve(org_id, workspace_id, raw_alias, language, alias_type_hint):
    key = canonicalizeAlias(raw_alias)      # NFC; casefold; trim;
                                            # collapse internal whitespace;
                                            # alias_type-specific normalization
    candidates = ACTIVE aliases WHERE
        org_id = org AND alias_hash = hash(key)
        AND (language IS NULL OR language = requested OR requested IS NULL)
        AND (alias_type_hint IS NULL OR alias_type = alias_type_hint)

    distinct_entities = distinct(candidates.entity_id)

    if len(distinct_entities) == 1:
        return RESOLVED(entity = that entity, matched_alias, confidence = 1.0)

    if len(distinct_entities) > 1:
        scoped = [e for e in distinct_entities
                  if e.workspace_id = workspace_id OR e.workspace_id IS GLOBAL]
        if len(scoped) == 1:
            return RESOLVED(entity = scoped[0], disambiguation = "workspace")
        record resolution candidates (all, with scores)
        return AMBIGUOUS_ENTITY(candidates)

    if len(distinct_entities) == 0:
        record unresolved alias occurrence (hash, context, count)
        return UNRESOLVED
```

Never merge on ambiguity. Never select by highest string similarity alone. Fuzzy similarity MAY populate `entity_resolution_candidates.score` for a curator, but a human must resolve.

### 5.6 Ambiguous entities

An entity with `status = AMBIGUOUS` is not usable as a claim subject or relationship endpoint. Candidate records store the competing entity IDs, score, source evidence and resolution status. Resolution requires a curator or reviewer decision (`resolve_entity` operation) recorded in `reviews` with `target_type = 'ENTITY_RESOLUTION'`.

### 5.7 Entity merges

1. Curator selects a surviving entity and one or more absorbed entities.
2. System computes the payload hash of the merge request (survivor ID, absorbed IDs, alias list, rationale) using canonical JSON.
3. Reviewer approves that exact hash (distinct from the submitter by default).
4. Transaction: absorbed entities become `MERGED` with `merged_into_id = survivor`; their `ACTIVE` aliases are transferred to the survivor; a `entity_merges` record is written; audit event emitted.
5. Historical knowledge revisions keep their original `entity_id` references. Resolution follows the merge chain at query time via a recursive CTE (`canonical_entity_id`). A revision is never rewritten.
6. Merge is irreversible through normal operations; an erroneous merge requires a new split/correction transaction with its own review.

### 5.8 Entity splits

1. Curator names a new entity and selects which aliases move to it.
2. Reviewer approves the split payload hash.
3. New entity created; selected aliases moved; old entity remains `ACTIVE` or becomes `SPLIT` with `split_into_id`.
4. Historical revisions retain the original entity reference; new revisions reference the new entity. No backfill.

### 5.9 Entity provenance and lifecycle

Every entity records who or what created it (human, connector, extraction proposal) and the source revision if derived. Entity creation from extraction is a proposal; it becomes `ACTIVE` only after review. Archival sets `ARCHIVED` and retains aliases and links. Deletion is not a domain operation; use `ARCHIVED` plus erasure workflow for personal data.

### 5.10 Entity vs. knowledge item

| Entity | Knowledge item |
|---|---|
| Represents a thing in the world | Represents a statement about things |
| Has aliases and resolution | Has revisions and approval |
| Can be ambiguous | Can be contradicted |
| Can be merged/split | Can be superseded |
| Rarely has evidence (provenance of identity) | Must have evidence for factual types |

## 6. Knowledge items and revisions

### 6.1 Knowledge item (stable identity)

Fields: `knowledge_id`, `organization_id`, `workspace_id`, `type`, `status`, `current_revision_id` (nullable), `supersedes_id` (nullable), `owner_user_id` (nullable, only for personal scope), `sharing_state`, `authority`, `created_by_type`, `created_by_id`, timestamps.

`current_revision_id` MUST point to the revision that is currently approved, or be `NULL` for an item that has never been approved. Proposed revisions never change it.

### 6.2 Knowledge revision (immutable)

Fields: `revision_id`, `knowledge_id`, `revision_number`, `title`, `content`, `structured`, `language`, `content_hash`, `hash_algorithm`, `canonicalization_version`, `extraction_confidence`, `status`, `recorded_at`, `superseded_at`, `created_by_type`, `created_by_id`, `proposal_key`.

Revision `status`: `PROPOSED`, `VALIDATING`, `PENDING_REVIEW`, `APPROVED`, `REJECTED`, `QUARANTINED`, `SUPERSEDED`.

- `recorded_at` = transaction-time start.
- `superseded_at` = transaction-time end when a later revision becomes current.
- `revision_number` monotonically increases per item; enforced by a unique constraint and a helper function.
- `content_hash` is computed as specified in §12.

### 6.3 Structured content by type

`structured` is a JSONB object with a type-specific shape:

| Type | Required fields |
|---|---|
| `FACT` | `{ "claims": [...], "summary": string }` — claims are also stored rows in `knowledge_claims` |
| `NOTE` | `{ "tags": string[], "context": string }` |
| `PLAYBOOK` | `{ "steps": [{"order": int, "text": string, "requires": string[]}], "prerequisites": string[], "applies_to_entity_ids": string[] }` |
| `DECISION` | `{ "decision": string, "rationale": string, "alternatives": string[], "decided_at": date, "decision_maker_entity_ids": string[], "replaces_decision_id": string|null }` |

`content` is the canonical human-readable rendering; `structured` is the machine-readable rendering. Both participate in the content hash.

### 6.4 When to use a structured claim

Use a `knowledge_claim` when the statement:

- has a canonical subject entity and a predicate from the controlled vocabulary;
- needs to participate in contradiction, scope, or temporal comparison;
- is expected to be updated independently of surrounding prose.

Use ordinary text (NOTE, prose sections of PLAYBOOK or DECISION) when the statement is contextual, procedural, or not safely reducible to subject–predicate–object. A revision MAY contain both.

## 7. Claims

### 7.1 Structure

| Field | Meaning |
|---|---|
| `claim_id` | UUID |
| `revision_id` | Owning immutable revision |
| `subject_entity_id` | Canonical subject entity (required for structured claims) |
| `predicate` | Controlled vocabulary term |
| `object_kind` | `ENTITY`, `NUMBER`, `STRING`, `DATE`, `BOOLEAN`, `DATETIME` |
| `object_entity_id` | Required when `object_kind = ENTITY` |
| `object_literal` | JSONB typed literal otherwise: `{"value":..., "unit":..., "currency":..., "precision":...}` |
| `qualifiers` | JSONB, schema below |
| `polarity` | `ASSERT` or `DENY` |
| `valid_from`, `valid_until` | Valid time of the claim |
| `assertion_mode` | `FACTUAL`, `HYPOTHETICAL`, `NEGATED_REPORT` |

### 7.2 Predicate vocabulary (initial)

`sells`, `costs`, `manages`, `employs`, `applies_to`, `requires`, `owns`, `located_in`, `supports`, `depends_on`, `decided`, `replaces`, `is_member_of`, `is_version_of`.

Predicates are extensible by migration only; arbitrary model-generated predicates are stored as `UNCLASSIFIED` with the raw predicate in qualifiers and MUST NOT drive contradiction detection.

### 7.3 Qualifier schema

```json
{
  "temporal": { "from": "ISO-8601|null", "to": "ISO-8601|null" },
  "geographic": ["entity_id-or-ISO-country-code"],
  "conditions": ["string"],
  "exceptions": ["string"],
  "scope": { "workspace_id": "uuid|null", "audience": "string|null" },
  "measurement": { "unit": "string", "precision": "string", "currency": "string" },
  "source_assertion": "DIRECT|INFERRED|TRANSLATED"
}
```

### 7.4 Examples

| Natural language | Structured representation |
|---|---|
| "Company A sells Product B." | subject=Company A, predicate=`sells`, object=ENTITY Product B |
| "Product B costs USD 50." | subject=Product B, predicate=`costs`, object_literal=`{"value":50,"currency":"USD"}`, valid_from set |
| "Employee C manages Department D." | subject=Employee C, predicate=`manages`, object=ENTITY Department D, qualifier scope workspace |
| "Policy E applies to Enterprise customers." | subject=Policy E, predicate=`applies_to`, object=ENTITY Enterprise customer segment |

### 7.5 Deterministic contradiction rule

Two `APPROVED` claims contradict when all of the following hold:

1. Same `subject_entity_id` (after canonical entity resolution through merge chains).
2. Same `predicate`.
3. Overlapping valid-time intervals.
4. Compatible `scope` and `geographic` qualifiers.
5. Different `object_entity_id` or different typed literal value.
6. Neither claim is `polarity = DENY` of the other (that is an explicit negation, not necessarily a contradiction).

When triggered, a `conflicts` record of kind `CONTRADICTION` is created with both claim IDs. Claims are never merged or overwritten. Resolution is a reviewed relation (`CONTRADICTS` plus a resolution note) or a new superseding revision.

## 8. Evidence

`knowledge_evidence` links a revision (or a specific claim) to a source revision:

| Field | Meaning |
|---|---|
| `evidence_id` | UUID |
| `revision_id` | Immutable revision supported |
| `claim_id` | Nullable; specific claim supported |
| `source_revision_id` | Immutable source snapshot |
| `locator` | JSONB: page, section, char offsets, cell, timestamp in transcript |
| `quote` | Verbatim extracted text |
| `quote_hash` | SHA-256 of normalized quote |
| `extraction_method` | `HUMAN`, `CONNECTOR`, `RULE`, `LLM` |
| `extraction_provider`, `extraction_model`, `pipeline_version` | Model/pipeline metadata |
| `confidence` | Extraction quality metadata, nullable |
| `status` | `ACTIVE`, `REQUIRES_VERIFICATION`, `REJECTED`, `SUPERSEDED` |
| `recorded_at`, `verified_at` | Timestamps |

Rules:

- Evidence rows are append-only; a replacement is a new row with the old row set `SUPERSEDED`.
- Adding evidence does not change the revision content hash (evidence is not content).
- A source revision change marks affected evidence `REQUIRES_VERIFICATION`, not the knowledge item false.
- Approval guard: `FACT`, `DECISION` and `PLAYBOOK` proposals MUST have at least one `ACTIVE` evidence row; `NOTE` MAY be waived with a recorded reason.

## 9. Relationships

`knowledge_relationships` endpoints may be `KNOWLEDGE` or `ENTITY`, giving four combinations. Fields: `relationship_id`, `organization_id`, `from_kind`, `from_id`, `to_kind`, `to_id`, `relation_type`, `status` (`PROPOSED`, `APPROVED`, `REJECTED`), provenance, timestamps.

Types: `DERIVED_FROM`, `SUPPORTED_BY`, `CONTRADICTS`, `SUPERSEDES`, `APPLIES_TO`, `DEPENDS_ON`, `RELATED_TO`, `REPLACES`.

- Relationships attach to **stable knowledge identities** (not revisions), so they survive revisions. When a relationship's truth depends on specific content, attach it to a claim instead or include it in the revision's `structured` data.
- Only `APPROVED` relationships participate in graph traversal and ranking.
- A relationship between a private item and a shared item MUST NOT be traversable by users lacking access to both endpoints.

## 10. Reviews and verification

### 10.1 Review

A review is an immutable, attributable decision bound to a target and its content hash:

`review_id`, `organization_id`, `target_type` (`KNOWLEDGE_REVISION`, `RELATIONSHIP`, `ENTITY_MERGE`, `ENTITY_SPLIT`, `ENTITY_RESOLUTION`, `ERASURE`), `target_id`, `revision_id` (nullable), `content_hash`, `hash_algorithm`, `canonicalization_version`, `decision` (`APPROVE`, `REJECT`, `QUARANTINE`, `RELEASE`, `MODIFY`), `reviewer_id`, `reviewer_role`, `decision_context`, `comments`, `signature`, `created_at`.

An approval is applicable only when all of the following match the current state: `target_id`, `revision_id` (when applicable), `content_hash`, `canonicalization_version`, `hash_algorithm`. `MODIFY` is not an approval; the modified revision receives a new hash and requires a new `APPROVE`.

### 10.2 Verification policy

`verification_policies`: scope by organization, optional workspace, optional knowledge type, optional category; `trigger` (`NEVER`, `PERIODIC`, `ON_SOURCE_CHANGE`, `ON_EXPIRY`); `interval_days`; `grace_days`; required authority level; enabled flag.

`verification_runs`: immutable record of policy, revision hash, evidence hashes, outcome (`PASS`, `FAIL`, `INCONCLUSIVE`), checked_at, actor (system identity or human), and details.

Policy outcome mapping:

| Outcome | Evidence status | Knowledge status |
|---|---|---|
| `PASS` | `ACTIVE`, `verified_at` set | unchanged (`APPROVED` stays) |
| `FAIL` — evidence no longer supports claim | `REJECTED` | `STALE` → review → `REJECTED` or new revision |
| `FAIL` — source changed but claim still supported | `ACTIVE`, `verified_at` set | unchanged; a note is attached |
| `INCONCLUSIVE` | `REQUIRES_VERIFICATION` | `STALE` after grace period |

## 11. Bitemporal history

Two independent time axes:

- **Valid time** — when a statement was true in the real world. Stored on revisions and claims as `valid_from`, `valid_until` (exclusive upper bound; `NULL` = open-ended).
- **Transaction time** — when the system recorded a revision (`recorded_at`) and when it ceased to be current (`superseded_at`).

### 11.1 "What did the company believe on 2026-11-01?"

```sql
SELECT kr.*
FROM knowledge_revisions kr
JOIN knowledge_items ki ON ki.knowledge_id = kr.knowledge_id
WHERE ki.organization_id = $1
  AND kr.status = 'APPROVED'
  AND kr.recorded_at      <= $as_recorded       -- known by then
  AND (kr.superseded_at IS NULL OR kr.superseded_at > $as_recorded)
  AND (kr.valid_from IS NULL OR kr.valid_from <= $as_valid)
  AND (kr.valid_until IS NULL OR kr.valid_until >  $as_valid);
```

### 11.2 "What do we know today about the actual price on 2026-11-01?"

```sql
SELECT c.*
FROM knowledge_claims c
JOIN knowledge_revisions kr ON kr.revision_id = c.revision_id
JOIN knowledge_items ki ON ki.knowledge_id = kr.knowledge_id
WHERE ki.organization_id = $1
  AND kr.status = 'APPROVED'
  AND kr.recorded_at <= $as_recorded
  AND (kr.superseded_at IS NULL OR kr.superseded_at > $as_recorded)
  AND c.predicate = 'costs'
  AND c.valid_from <= $as_valid
  AND (c.valid_until IS NULL OR c.valid_until > $as_valid);
-- $as_recorded defaults to now() for "what we know today".
```

### 11.3 Corrections

A correction is a new revision with a new valid-time interval, linked by `SUPERSEDES`. The old revision remains queryable under its original transaction time. There is no in-place time travel rewrite.

## 12. Content canonicalization and hashing

### 12.1 Canonicalization version `CH-CANON-v1`

Input fields (and only these): `title`, `content`, `structured`, `language`, `valid_from`, `valid_until`, the set of claims attached to the revision, and the set of entity links attached to the revision. Valid time is part of reviewed content: a correction requires a new revision.

Steps:

1. Normalize strings to Unicode NFC.
2. Normalize line endings (`CRLF`/`CR` → `LF`).
3. Strip trailing whitespace on each line; make no other whitespace changes.
4. Canonicalize JSON per RFC 8785 (JCS): UTF-8, keys sorted by UTF-16 code unit, shortest-form numbers, arrays order-preserving.
5. Sort the claim array by canonical JSON of each element; sort entity links by `(entity_id, role, ordinal)`.
6. Build the canonical object: `{"v":"CH-CANON-v1","title":...,"content":...,"structured":...,"language":...,"validFrom":...,"validUntil":...,"claims":[...],"entityLinks":[...]}`.
7. `content_hash = SHA-256(UTF8(JCS(canonical object)))`.

Excluded from the hash: all IDs, timestamps, statuses, confidence, authority, evidence, verification results, reviewer identity, organization and workspace. Rationale: these are provenance or state, not reviewed content. Evidence changes drive staleness through verification policies, not through approval invalidation.

### 12.2 Hash version changes

If canonicalization changes, increment the version and record `hash_algorithm` and `canonicalization_version` on every revision and review. A review under an older version is not applicable to a revision hashed under a newer one. Migration requires re-review of affected approved revisions; this is an explicit migration cost, not an automatic rehash.

## 13. Confidence, authority and verification

### 13.1 Authority (source-derived, enumerated)

`PRIMARY_INTERNAL` (authoritative internal policy/system of record), `INTERNAL_POLICY`, `INTERNAL_WORKING`, `EXTERNAL_AUTHORITATIVE`, `EXTERNAL_SECONDARY`, `CONVERSATIONAL`, `UNVERIFIED_MANUAL`.

Authority is assigned from the source type and curator overrides; it is never produced by a model. Ranking uses authority; approval does not require a minimum authority level unless a policy says so.

### 13.2 Confidence (extraction quality only)

- Stored as nullable `numeric(4,3)` plus `confidence_source` (`MODEL_SELF_REPORT`, `HEURISTIC`, `HUMAN`).
- MUST NOT be interpreted as P(claim is true).
- Permitted uses: prioritizing review queues, choosing which of several extraction candidates to present first, filtering obviously bad extractions below a documented threshold.
- Prohibited uses: auto-approval, ranking as truth, overriding verification or authority.

### 13.3 Verification

Derived from applicable `verification_policies` and recorded in `verification_runs`. Stored on the revision as `last_verified_at` and `verification_state` (`UNVERIFIED`, `CURRENT`, `DUE`, `FAILED`). Verification is independent of both confidence and authority.

## 14. ER diagram (core)

```mermaid
erDiagram
    ORGANIZATION ||--o{ WORKSPACE : contains
    ORGANIZATION ||--o{ USER : has
    ORGANIZATION ||--o{ SOURCE : owns
    SOURCE ||--o{ SOURCE_REVISION : "has immutable"
    ORGANIZATION ||--o{ ENTITY : owns
    ENTITY ||--o{ ENTITY_ALIAS : "known as"
    ENTITY ||--o{ ENTITY_RESOLUTION_CANDIDATE : "ambiguous with"
    ORGANIZATION ||--o{ KNOWLEDGE_ITEM : owns
    KNOWLEDGE_ITEM ||--o{ KNOWLEDGE_REVISION : "has immutable"
    KNOWLEDGE_ITEM ||--o| KNOWLEDGE_REVISION : "current_revision_id"
    KNOWLEDGE_REVISION ||--o{ KNOWLEDGE_CLAIM : asserts
    KNOWLEDGE_REVISION ||--o{ KNOWLEDGE_EVIDENCE : supported_by
    SOURCE_REVISION ||--o{ KNOWLEDGE_EVIDENCE : "provides passage"
    KNOWLEDGE_REVISION ||--o{ REVIEW : "reviewed by"
    KNOWLEDGE_ITEM ||--o{ KNOWLEDGE_RELATIONSHIP : endpoint
    ENTITY ||--o{ KNOWLEDGE_RELATIONSHIP : endpoint
    ORGANIZATION ||--o{ VERIFICATION_POLICY : defines
    VERIFICATION_POLICY ||--o{ VERIFICATION_RUN : produces
    KNOWLEDGE_REVISION ||--o{ VERIFICATION_RUN : checked_by
    ORGANIZATION ||--o{ CONFLICT : detects
    ORGANIZATION ||--o{ AUDIT_EVENT : records
```

## 15. Domain-level invariants checklist

- [ ] No knowledge item exists without an owning organization and workspace.
- [ ] No approved revision without an applicable review bound to its hash.
- [ ] No factual revision without evidence unless a waiver is recorded.
- [ ] No claim with an unresolved subject entity.
- [ ] No ambiguous entity used as a claim subject.
- [ ] No relationship with a non-canonical endpoint.
- [ ] No mutation of source revisions, knowledge revisions, claims, reviews or audit events.
- [ ] No silent merge of entities, claims or knowledge items.
- [ ] No automatic promotion of private knowledge.
- [ ] No approval surviving a content change.

All are enforced in `03-POSTGRESQL-SCHEMA.md`, `04-LIFECYCLE-AND-RBAC.md` and tested in `12-ACCEPTANCE-AND-TEST-PLAN.md`.

## 16. Canonical claim object for hashing (`CH-CANON-v1`)

The claim array in the content hash uses this exact JCS-canonical object, not the
API's alias-based input:

```json
{
  "claimId": "uuid",
  "subjectEntityId": "uuid",
  "predicate": "lowercase controlled term or 'unclassified'",
  "objectKind": "ENTITY|NUMBER|STRING|DATE|BOOLEAN|DATETIME",
  "objectEntityId": "uuid|null",
  "objectLiteral": "JCS object|null",
  "polarity": "ASSERT|DENY",
  "assertionMode": "FACTUAL|HYPOTHETICAL|NEGATED_REPORT",
  "qualifiers": "JCS object",
  "validFrom": "ISO-8601|null",
  "validUntil": "ISO-8601|null"
}
```

`entityLinks` in the hash is derived after alias resolution as the sorted set of
`(entity_id, role, ordinal)` triples. Alias strings themselves are not hashed; the
resolved canonical IDs are. API inputs using `subjectAlias`/`objectAlias` are resolved
before hashing, and an unresolved alias blocks proposal creation.
