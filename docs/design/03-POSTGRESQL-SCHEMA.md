# 03 — PostgreSQL schema (design artifact)

> **This document is a design artifact. It is declarative DDL, not a migration. It has not been executed against any database.**

## 1. Design rules

1. Every tenant table has `organization_id` and is covered by RLS.
2. Immutable tables have trigger-level guards; application discipline is not sufficient.
3. Status columns are the only mutable columns on otherwise immutable records.
4. Foreign keys are `RESTRICT` on deletion by default; soft deletion uses status columns.
5. `updated_at` is maintained by a trigger on mutable tables only.
6. All indexes that enforce conformance are `UNIQUE`; performance indexes are documented as such.
7. The runtime role `app_runtime` has `SELECT, INSERT, UPDATE, DELETE` on application tables but is **not** the table owner and does **not** have `BYPASSRLS`. `app_migrate` owns schema objects and is used only by migrations. `app_admin` may read all tenants for support and every use is audited.

## 2. Extensions and roles

```sql
CREATE EXTENSION IF NOT EXISTS pgcrypto;   -- gen_random_uuid, digest
CREATE EXTENSION IF NOT EXISTS pg_trgm;    -- trigram lexical fallback
-- Phase 7 only; do not install in MVP:
-- CREATE EXTENSION IF NOT EXISTS vector;

-- Roles (created by infrastructure, not by the application):
-- CREATE ROLE app_runtime  NOLOGIN;
-- CREATE ROLE app_migrate  NOLOGIN;
-- CREATE ROLE app_admin    NOLOGIN;  -- must not have BYPASSRLS; uses explicit audited views
-- GRANT app_runtime TO <login role used by the API>;
```

## 3. Enumerated types

```sql
CREATE TYPE workspace_kind      AS ENUM ('GLOBAL','PROJECT','PERSONAL');
CREATE TYPE workspace_visibility AS ENUM ('ORGANIZATION','WORKSPACE','PRIVATE');
CREATE TYPE org_role            AS ENUM ('OWNER','ADMIN','CURATOR','REVIEWER','CONTRIBUTOR','MEMBER');
CREATE TYPE workspace_role      AS ENUM ('WORKSPACE_ADMIN','CURATOR','REVIEWER','CONTRIBUTOR','READER');
CREATE TYPE actor_type          AS ENUM ('USER','AGENT','SERVICE','SYSTEM');
CREATE TYPE knowledge_type      AS ENUM ('FACT','NOTE','PLAYBOOK','DECISION');
CREATE TYPE knowledge_status    AS ENUM ('PROPOSED','PENDING_REVIEW','APPROVED','STALE','SUPERSEDED','REJECTED','QUARANTINED');
CREATE TYPE revision_status     AS ENUM ('PROPOSED','VALIDATING','PENDING_REVIEW','APPROVED','REJECTED','QUARANTINED','SUPERSEDED');
CREATE TYPE evidence_status     AS ENUM ('ACTIVE','REQUIRES_VERIFICATION','REJECTED','SUPERSEDED');
CREATE TYPE entity_status       AS ENUM ('ACTIVE','AMBIGUOUS','MERGED','SPLIT','ARCHIVED');
CREATE TYPE relationship_status AS ENUM ('PROPOSED','APPROVED','REJECTED');
CREATE TYPE source_kind         AS ENUM ('WEB','DOCUMENT','CONVERSATION','APPLICATION','MANUAL');
CREATE TYPE source_status       AS ENUM ('ACTIVE','DISCONTINUED','DELETED_AT_SOURCE');
CREATE TYPE authority_level     AS ENUM ('PRIMARY_INTERNAL','INTERNAL_POLICY','INTERNAL_WORKING','EXTERNAL_AUTHORITATIVE','EXTERNAL_SECONDARY','CONVERSATIONAL','UNVERIFIED_MANUAL');
CREATE TYPE review_decision     AS ENUM ('APPROVE','REJECT','QUARANTINE','RELEASE','MODIFY');
CREATE TYPE review_target       AS ENUM ('KNOWLEDGE_REVISION','RELATIONSHIP','ENTITY_MERGE','ENTITY_SPLIT','ENTITY_RESOLUTION','ERASURE');
CREATE TYPE job_status          AS ENUM ('QUEUED','RUNNING','SUCCEEDED','FAILED','DEAD','CANCELLED');
CREATE TYPE verification_outcome AS ENUM ('PASS','FAIL','INCONCLUSIVE');
CREATE TYPE conflict_kind       AS ENUM ('CONTRADICTION','DUPLICATE','STALE_EVIDENCE','AMBIGUOUS_ENTITY');
CREATE TYPE conflict_status     AS ENUM ('OPEN','RESOLVED','DISMISSED');
CREATE TYPE sharing_state       AS ENUM ('PRIVATE','SHARING_PROPOSED','APPROVED_SHARED','ACCESS_REVOKED');
CREATE TYPE claim_polarity      AS ENUM ('ASSERT','DENY');
CREATE TYPE claim_object_kind   AS ENUM ('ENTITY','NUMBER','STRING','DATE','BOOLEAN','DATETIME');
CREATE TYPE assertion_mode      AS ENUM ('FACTUAL','HYPOTHETICAL','NEGATED_REPORT');
CREATE TYPE extraction_method   AS ENUM ('HUMAN','CONNECTOR','RULE','LLM');
CREATE TYPE endpoint_kind       AS ENUM ('KNOWLEDGE','ENTITY');
CREATE TYPE erasure_status      AS ENUM ('REQUESTED','IN_REVIEW','APPROVED','EXECUTED','REJECTED','ON_HOLD');
```

## 4. Tenancy and identity

```sql
CREATE TABLE organizations (
    organization_id  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    slug             text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,62}$'),
    name             text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
    settings         jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at       timestamptz NOT NULL DEFAULT now(),
    updated_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE users (
    user_id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id  uuid NOT NULL REFERENCES organizations(organization_id) ON DELETE RESTRICT,
    email            text NOT NULL,
    display_name     text NOT NULL CHECK (length(display_name) BETWEEN 1 AND 200),
    status           text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','DEACTIVATED','ERASED')),
    key_id           uuid,                       -- crypto-shredding key reference (see 05 §8)
    last_active_at   timestamptz,
    created_at       timestamptz NOT NULL DEFAULT now(),
    updated_at       timestamptz NOT NULL DEFAULT now(),
    CHECK (email = lower(email))                 -- P0-002
);
CREATE UNIQUE INDEX uq_users_email ON users(organization_id, lower(email));

CREATE TABLE organization_members (
    organization_id  uuid NOT NULL REFERENCES organizations(organization_id) ON DELETE RESTRICT,
    user_id          uuid NOT NULL REFERENCES users(user_id) ON DELETE RESTRICT,
    role             org_role NOT NULL,
    granted_by       uuid REFERENCES users(user_id),
    granted_at       timestamptz NOT NULL DEFAULT now(),
    revoked_at       timestamptz,
    PRIMARY KEY (organization_id, user_id)
);

CREATE TABLE workspaces (
    workspace_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id  uuid NOT NULL REFERENCES organizations(organization_id) ON DELETE RESTRICT,
    kind             workspace_kind NOT NULL,
    slug             text NOT NULL CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,62}$'),
    name             text NOT NULL,
    visibility       workspace_visibility NOT NULL,
    owner_user_id    uuid REFERENCES users(user_id),   -- required iff kind = PERSONAL
    parent_workspace_id uuid REFERENCES workspaces(workspace_id),
    status           text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','ARCHIVED')),
    created_at       timestamptz NOT NULL DEFAULT now(),
    updated_at       timestamptz NOT NULL DEFAULT now(),
    UNIQUE (organization_id, kind, slug),
    UNIQUE (workspace_id, organization_id),
    CONSTRAINT personal_has_owner CHECK (
        (kind = 'PERSONAL' AND owner_user_id IS NOT NULL AND visibility = 'PRIVATE')
        OR (kind <> 'PERSONAL' AND owner_user_id IS NULL)
    )
);

CREATE TABLE workspace_members (
    workspace_id     uuid NOT NULL REFERENCES workspaces(workspace_id) ON DELETE RESTRICT,
    organization_id  uuid NOT NULL REFERENCES organizations(organization_id) ON DELETE RESTRICT,
    user_id          uuid NOT NULL REFERENCES users(user_id) ON DELETE RESTRICT,
    role             workspace_role NOT NULL,
    granted_by       uuid REFERENCES users(user_id),
    granted_at       timestamptz NOT NULL DEFAULT now(),
    revoked_at       timestamptz,
    PRIMARY KEY (workspace_id, user_id),
    FOREIGN KEY (workspace_id, organization_id) REFERENCES workspaces(workspace_id, organization_id)
);
```

## 5. Agents, credentials and budgets

```sql
CREATE TABLE agents (
    agent_id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id       uuid NOT NULL REFERENCES organizations(organization_id) ON DELETE RESTRICT,
    name                  text NOT NULL,
    owner_user_id         uuid NOT NULL REFERENCES users(user_id),
    default_workspace_id  uuid REFERENCES workspaces(workspace_id),
    status                text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','SUSPENDED','REVOKED')),
    capabilities          jsonb NOT NULL DEFAULT '[]'::jsonb,
    request_limit_per_min integer NOT NULL DEFAULT 120 CHECK (request_limit_per_min > 0),
    token_limit_per_day   integer NOT NULL DEFAULT 200000 CHECK (token_limit_per_day > 0),
    cost_limit_usd_day    numeric(10,2) NOT NULL DEFAULT 5.00 CHECK (cost_limit_usd_day >= 0),
    created_at            timestamptz NOT NULL DEFAULT now(),
    updated_at            timestamptz NOT NULL DEFAULT now(),
    revoked_at            timestamptz
);

CREATE TABLE agent_credentials (
    credential_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id   uuid NOT NULL REFERENCES organizations(organization_id) ON DELETE RESTRICT,
    agent_id          uuid NOT NULL REFERENCES agents(agent_id) ON DELETE RESTRICT,
    token_prefix      text NOT NULL,             -- first 12 chars, safe to display
    token_hash        text NOT NULL UNIQUE,      -- SHA-256 of the full token
    key_id            uuid NOT NULL,             -- reference to external KMS/key store
    scopes            jsonb NOT NULL,            -- explicit tool/resource allowlist
    expires_at        timestamptz NOT NULL,
    rotated_from      uuid REFERENCES agent_credentials(credential_id),
    revoked_at        timestamptz,
    last_used_at      timestamptz,
    created_at        timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE access_grants (
    grant_id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id   uuid NOT NULL REFERENCES organizations(organization_id) ON DELETE RESTRICT,
    agent_id          uuid NOT NULL REFERENCES agents(agent_id) ON DELETE RESTRICT,
    user_id           uuid REFERENCES users(user_id),   -- on-behalf-of, never a reviewer identity
    workspace_id      uuid REFERENCES workspaces(workspace_id),
    permissions       jsonb NOT NULL,
    scope             jsonb NOT NULL DEFAULT '{}'::jsonb,
    expires_at        timestamptz,
    revoked_at        timestamptz,
    granted_by        uuid NOT NULL REFERENCES users(user_id),
    created_at        timestamptz NOT NULL DEFAULT now(),
    CHECK (revoked_at IS NULL OR expires_at IS NULL OR revoked_at <= expires_at),
    -- P0-003: CHECK cannot contain a subquery; jsonb ? tests array membership
    CHECK (NOT (permissions ? 'approve' OR permissions ? 'quarantine'
             OR permissions ? 'release' OR permissions ? 'revoke'
             OR permissions ? 'erase' OR permissions ? 'delete'
             OR permissions ? 'audit' OR permissions ? 'manage_policy'))
);

-- Service identities (job workers) are not agents and carry no user grants.
CREATE TABLE service_grants (
    service_principal text NOT NULL,
    organization_id   uuid NOT NULL REFERENCES organizations(organization_id) ON DELETE RESTRICT,
    permissions       jsonb NOT NULL,
    workspace_id      uuid REFERENCES workspaces(workspace_id),
    expires_at        timestamptz,
    granted_by        uuid NOT NULL REFERENCES users(user_id),
    created_at        timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (service_principal, organization_id),
    -- P0-003: CHECK cannot contain a subquery; jsonb ? tests array membership
    CHECK (NOT (permissions ? 'approve' OR permissions ? 'quarantine'
             OR permissions ? 'release' OR permissions ? 'revoke'
             OR permissions ? 'erase' OR permissions ? 'delete'
             OR permissions ? 'audit' OR permissions ? 'manage_policy'))
);

CREATE TABLE usage_counters (
    organization_id   uuid NOT NULL REFERENCES organizations(organization_id) ON DELETE RESTRICT,
    agent_id          uuid NOT NULL REFERENCES agents(agent_id) ON DELETE RESTRICT,
    window_start      timestamptz NOT NULL,
    requests          integer NOT NULL DEFAULT 0,
    tokens            integer NOT NULL DEFAULT 0,
    cost_usd          numeric(12,4) NOT NULL DEFAULT 0,
    loop_hits         integer NOT NULL DEFAULT 0,
    PRIMARY KEY (agent_id, window_start),
    UNIQUE (organization_id, agent_id, window_start)
);
```

## 6. Integrations and sources

```sql
CREATE TABLE integrations (
    integration_id    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id   uuid NOT NULL REFERENCES organizations(organization_id) ON DELETE RESTRICT,
    connector_id      text NOT NULL,             -- 'web','pdf','text','slack', ...
    name              text NOT NULL,
    config            jsonb NOT NULL DEFAULT '{}'::jsonb,
    credential_ref    text,                      -- secret-manager handle, never a secret
    status            text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','PAUSED','ERROR','DISCONNECTED')),
    last_sync_at      timestamptz,
    created_by        uuid NOT NULL REFERENCES users(user_id),
    created_at        timestamptz NOT NULL DEFAULT now(),
    updated_at        timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sources (
    source_id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id   uuid NOT NULL REFERENCES organizations(organization_id) ON DELETE RESTRICT,
    workspace_id      uuid NOT NULL REFERENCES workspaces(workspace_id) ON DELETE RESTRICT,
    integration_id    uuid REFERENCES integrations(integration_id),
    kind              source_kind NOT NULL,
    external_ref      text,
    title             text NOT NULL,
    url               text,
    default_authority authority_level NOT NULL DEFAULT 'UNVERIFIED_MANUAL',
    metadata          jsonb NOT NULL DEFAULT '{}'::jsonb,
    status            source_status NOT NULL DEFAULT 'ACTIVE',
    created_by_type   actor_type NOT NULL DEFAULT 'USER',
    created_by_id     uuid NOT NULL,
    created_at        timestamptz NOT NULL DEFAULT now(),
    updated_at        timestamptz NOT NULL DEFAULT now()    -- P0-005
    -- P0-004: partial constraints must be indexes
);
CREATE UNIQUE INDEX uq_sources_external ON sources(organization_id, kind, external_ref) WHERE external_ref IS NOT NULL;

CREATE TABLE source_revisions (
    source_revision_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id   uuid NOT NULL REFERENCES organizations(organization_id) ON DELETE RESTRICT,
    source_id         uuid NOT NULL REFERENCES sources(source_id) ON DELETE RESTRICT,
    revision_number   integer NOT NULL CHECK (revision_number > 0),
    raw_content_hash  text NOT NULL CHECK (raw_content_hash ~ '^[0-9a-f]{64}$'),
    normalization_version text NOT NULL DEFAULT 'RAW-v1',
    raw_locator       text,                      -- object URI (post-MVP) or NULL if inline
    raw_bytes         bytea,                     -- MVP inline preservation of original bytes
    mime_type         text NOT NULL,
    byte_size         bigint NOT NULL CHECK (byte_size >= 0),
    extracted_text_hash text,
    extracted_text_uri  text,
    fetched_at        timestamptz NOT NULL DEFAULT now(),
    valid_at_source   timestamptz,
    status            text NOT NULL DEFAULT 'CURRENT' CHECK (status IN ('CURRENT','SUPERSEDED','FAILED')),
    metadata          jsonb NOT NULL DEFAULT '{}'::jsonb,
    UNIQUE (source_id, revision_number),
    UNIQUE (source_id, raw_content_hash, normalization_version)
);
```

## 7. Entities

```sql
CREATE TABLE entities (
    entity_id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id   uuid NOT NULL REFERENCES organizations(organization_id) ON DELETE RESTRICT,
    workspace_id      uuid REFERENCES workspaces(workspace_id),
    type              text NOT NULL CHECK (type IN ('PERSON','TEAM','PRODUCT','CUSTOMER_SEGMENT','POLICY','SYSTEM','PROJECT','LOCATION','PROCESS','CONCEPT','VENDOR')),
    canonical_name    text NOT NULL CHECK (length(canonical_name) BETWEEN 1 AND 300),
    description       text,
    status            entity_status NOT NULL DEFAULT 'ACTIVE',
    merged_into_id    uuid REFERENCES entities(entity_id),
    split_into_id     uuid REFERENCES entities(entity_id),
    provenance_source_revision_id uuid REFERENCES source_revisions(source_revision_id),
    created_by_type   actor_type NOT NULL DEFAULT 'USER',
    created_by_id     uuid NOT NULL,
    created_at        timestamptz NOT NULL DEFAULT now(),
    updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_entities_org_type ON entities(organization_id, type) WHERE status = 'ACTIVE';

CREATE TABLE entity_aliases (
    entity_alias_id   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id   uuid NOT NULL REFERENCES organizations(organization_id) ON DELETE RESTRICT,
    entity_id         uuid NOT NULL REFERENCES entities(entity_id) ON DELETE RESTRICT,
    alias             text NOT NULL CHECK (length(alias) BETWEEN 1 AND 300),
    alias_hash        text NOT NULL CHECK (alias_hash ~ '^[0-9a-f]{64}$'),
    alias_type        text NOT NULL CHECK (alias_type IN ('NAME','EMAIL','HANDLE','ACRONYM','TRANSLATION','EXTERNAL_ID')),
    language          text,
    status            text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','REJECTED')),
    provenance_source_revision_id uuid REFERENCES source_revisions(source_revision_id),
    created_by_type   actor_type NOT NULL DEFAULT 'USER',
    created_by_id     uuid NOT NULL,
    created_at        timestamptz NOT NULL DEFAULT now(),
    UNIQUE (organization_id, alias_hash, alias_type, language, entity_id)
);
CREATE INDEX ix_alias_resolution ON entity_aliases(organization_id, alias_hash) WHERE status = 'ACTIVE';

CREATE TABLE entity_resolution_candidates (
    candidate_id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id   uuid NOT NULL REFERENCES organizations(organization_id) ON DELETE RESTRICT,
    raw_alias         text NOT NULL,
    alias_hash        text NOT NULL,
    workspace_id      uuid REFERENCES workspaces(workspace_id),
    candidate_entity_id uuid NOT NULL REFERENCES entities(entity_id),
    score             numeric(4,3),
    rationale         text,
    status            text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','RESOLVED','DISMISSED')),
    resolved_to       uuid REFERENCES entities(entity_id),
    reviewed_by       uuid REFERENCES users(user_id),
    created_at        timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE unresolved_aliases (
    unresolved_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id   uuid NOT NULL REFERENCES organizations(organization_id) ON DELETE RESTRICT,
    raw_alias         text NOT NULL,
    alias_hash        text NOT NULL,
    context_revision_id uuid,
    occurrences       integer NOT NULL DEFAULT 1,
    first_seen_at     timestamptz NOT NULL DEFAULT now(),
    last_seen_at      timestamptz NOT NULL DEFAULT now(),
    UNIQUE (organization_id, alias_hash)
);

CREATE TABLE entity_merges (
    entity_merge_id   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id   uuid NOT NULL REFERENCES organizations(organization_id) ON DELETE RESTRICT,
    survivor_entity_id uuid NOT NULL REFERENCES entities(entity_id),
    absorbed_entity_ids uuid[] NOT NULL,
    payload_hash      text NOT NULL CHECK (payload_hash ~ '^[0-9a-f]{64}$'),
    canonicalization_version text NOT NULL,
    rationale         text NOT NULL,
    created_by        uuid NOT NULL REFERENCES users(user_id),
    approved_by       uuid REFERENCES users(user_id),
    created_at        timestamptz NOT NULL DEFAULT now(),
    applied_at        timestamptz
);

CREATE TABLE entity_splits (
    entity_split_id   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id   uuid NOT NULL REFERENCES organizations(organization_id) ON DELETE RESTRICT,
    source_entity_id  uuid NOT NULL REFERENCES entities(entity_id),
    new_entity_id     uuid NOT NULL REFERENCES entities(entity_id),
    moved_alias_ids   uuid[] NOT NULL,
    payload_hash      text NOT NULL,
    rationale         text NOT NULL,
    created_by        uuid NOT NULL REFERENCES users(user_id),
    approved_by       uuid REFERENCES users(user_id),
    created_at        timestamptz NOT NULL DEFAULT now(),
    applied_at        timestamptz
);
```

## 8. Knowledge

```sql
CREATE TABLE knowledge_items (
    knowledge_id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id   uuid NOT NULL REFERENCES organizations(organization_id) ON DELETE RESTRICT,
    workspace_id      uuid NOT NULL REFERENCES workspaces(workspace_id) ON DELETE RESTRICT,
    type              knowledge_type NOT NULL,
    status            knowledge_status NOT NULL DEFAULT 'PROPOSED',
    current_revision_id uuid,             -- FK added after knowledge_revisions exists
    supersedes_id     uuid REFERENCES knowledge_items(knowledge_id),
    owner_user_id     uuid REFERENCES users(user_id),   -- required iff workspace.kind = PERSONAL
    sharing_state     sharing_state NOT NULL DEFAULT 'PRIVATE',
    authority         authority_level NOT NULL DEFAULT 'UNVERIFIED_MANUAL',
    created_by_type   actor_type NOT NULL DEFAULT 'USER',
    created_by_id     uuid NOT NULL,
    created_at        timestamptz NOT NULL DEFAULT now(),
    updated_at        timestamptz NOT NULL DEFAULT now(),
    CHECK (current_revision_id IS NULL OR status IN ('APPROVED','STALE','PENDING_REVIEW','SUPERSEDED','QUARANTINED','REJECTED')),
    CHECK (status <> 'APPROVED' OR current_revision_id IS NOT NULL)
);
CREATE INDEX ix_items_org_ws_status ON knowledge_items(organization_id, workspace_id, status);

CREATE TABLE knowledge_revisions (
    revision_id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id   uuid NOT NULL REFERENCES organizations(organization_id) ON DELETE RESTRICT,
    knowledge_id      uuid NOT NULL REFERENCES knowledge_items(knowledge_id) ON DELETE RESTRICT,
    revision_number   integer NOT NULL CHECK (revision_number > 0),
    title             text NOT NULL CHECK (length(title) BETWEEN 1 AND 500),
    content           text NOT NULL,               -- plaintext, or tombstone for encrypted personal revisions
    structured        jsonb NOT NULL DEFAULT '{}'::jsonb,
    content_ciphertext bytea,
    structured_ciphertext bytea,
    wrapped_dek       bytea,
    key_id            uuid,                        -- per-user key for PERSONAL scope
    language          text NOT NULL DEFAULT 'en' CHECK (language ~ '^[a-z]{2,3}(-[A-Z][a-z]{3})?$'),
    content_hash      text NOT NULL CHECK (content_hash ~ '^[0-9a-f]{64}$'),
    hash_algorithm    text NOT NULL DEFAULT 'SHA-256',
    canonicalization_version text NOT NULL DEFAULT 'CH-CANON-v1',
    authority         authority_level NOT NULL DEFAULT 'UNVERIFIED_MANUAL',
    extraction_confidence numeric(4,3) CHECK (extraction_confidence IS NULL OR extraction_confidence BETWEEN 0 AND 1),
    confidence_source text CHECK (confidence_source IN ('MODEL_SELF_REPORT','HEURISTIC','HUMAN')),
    status            revision_status NOT NULL DEFAULT 'PROPOSED',
    valid_from        timestamptz,
    valid_until       timestamptz,
    recorded_at       timestamptz NOT NULL DEFAULT now(),
    superseded_at     timestamptz,
    last_verified_at  timestamptz,
    verification_state text NOT NULL DEFAULT 'UNVERIFIED' CHECK (verification_state IN ('UNVERIFIED','CURRENT','DUE','FAILED')),
    created_by_type   actor_type NOT NULL DEFAULT 'USER',
    created_by_id     uuid NOT NULL,
    proposal_key      uuid                                 -- P0-005
    CHECK (valid_until IS NULL OR valid_from IS NULL OR valid_until > valid_from),
    CHECK (superseded_at IS NULL OR superseded_at >= recorded_at),
    UNIQUE (knowledge_id, revision_number)                  -- P0-005
    -- P0-004: partial constraints must be indexes
);
CREATE UNIQUE INDEX uq_revision_proposal_key ON knowledge_revisions(organization_id, created_by_type, created_by_id, proposal_key) WHERE proposal_key IS NOT NULL;
ALTER TABLE knowledge_items ADD CONSTRAINT fk_items_current_revision
    FOREIGN KEY (current_revision_id) REFERENCES knowledge_revisions(revision_id) ON DELETE RESTRICT;

CREATE TABLE knowledge_entity_links (
    link_id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id   uuid NOT NULL REFERENCES organizations(organization_id) ON DELETE RESTRICT,
    revision_id       uuid NOT NULL REFERENCES knowledge_revisions(revision_id) ON DELETE RESTRICT,
    entity_id         uuid NOT NULL REFERENCES entities(entity_id) ON DELETE RESTRICT,
    role              text NOT NULL CHECK (role IN ('SUBJECT','OBJECT','APPLIES_TO','DECISION_MAKER','DEPENDS_ON','MENTIONED')),
    ordinal           integer NOT NULL DEFAULT 0,
    created_at        timestamptz NOT NULL DEFAULT now(),
    UNIQUE (revision_id, entity_id, role, ordinal)
);

CREATE TABLE knowledge_claims (
    claim_id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id   uuid NOT NULL REFERENCES organizations(organization_id) ON DELETE RESTRICT,
    revision_id       uuid NOT NULL REFERENCES knowledge_revisions(revision_id) ON DELETE RESTRICT,
    subject_entity_id uuid NOT NULL REFERENCES entities(entity_id) ON DELETE RESTRICT,
    predicate         text NOT NULL,
    object_kind       claim_object_kind NOT NULL,
    object_entity_id  uuid REFERENCES entities(entity_id),
    object_literal    jsonb,
    qualifiers        jsonb NOT NULL DEFAULT '{}'::jsonb,
    polarity          claim_polarity NOT NULL DEFAULT 'ASSERT',
    assertion_mode    assertion_mode NOT NULL DEFAULT 'FACTUAL',
    valid_from        timestamptz,
    valid_until       timestamptz,
    created_at        timestamptz NOT NULL DEFAULT now(),
    CHECK (object_kind <> 'ENTITY' OR object_entity_id IS NOT NULL),
    CHECK (object_kind =  'ENTITY' OR object_literal IS NOT NULL),
    CHECK (predicate ~ '^(unclassified|[a-z_]{2,60})$'),
    CHECK (valid_until IS NULL OR valid_from IS NULL OR valid_until > valid_from)
);
CREATE INDEX ix_claims_contradiction ON knowledge_claims(organization_id, subject_entity_id, predicate)
    WHERE assertion_mode = 'FACTUAL';

CREATE TABLE knowledge_evidence (
    evidence_id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id   uuid NOT NULL REFERENCES organizations(organization_id) ON DELETE RESTRICT,
    revision_id       uuid NOT NULL REFERENCES knowledge_revisions(revision_id) ON DELETE RESTRICT,
    claim_id          uuid REFERENCES knowledge_claims(claim_id),
    source_revision_id uuid NOT NULL REFERENCES source_revisions(source_revision_id) ON DELETE RESTRICT,
    locator           jsonb NOT NULL DEFAULT '{}'::jsonb,
    quote             text NOT NULL,               -- plaintext, or tombstone for encrypted personal evidence
    quote_hash        text NOT NULL,
    quote_ciphertext  bytea,
    wrapped_dek       bytea,
    key_id            uuid,
    extraction_method extraction_method NOT NULL,
    extraction_provider text,
    extraction_model  text,
    pipeline_version  text,
    confidence        numeric(4,3),
    status            evidence_status NOT NULL DEFAULT 'ACTIVE',
    superseded_by     uuid REFERENCES knowledge_evidence(evidence_id),
    recorded_at       timestamptz NOT NULL DEFAULT now(),
    verified_at       timestamptz,
    CHECK (confidence IS NULL OR confidence BETWEEN 0 AND 1)
);
CREATE INDEX ix_evidence_source ON knowledge_evidence(organization_id, source_revision_id)
    WHERE status = 'ACTIVE';

CREATE TABLE knowledge_relationships (
    relationship_id   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id   uuid NOT NULL REFERENCES organizations(organization_id) ON DELETE RESTRICT,
    from_kind         endpoint_kind NOT NULL,
    from_id           uuid NOT NULL,
    to_kind           endpoint_kind NOT NULL,
    to_id             uuid NOT NULL,
    relation_type     text NOT NULL CHECK (relation_type IN ('DERIVED_FROM','SUPPORTED_BY','CONTRADICTS','SUPERSEDES','APPLIES_TO','DEPENDS_ON','RELATED_TO','REPLACES')),
    status            relationship_status NOT NULL DEFAULT 'PROPOSED',
    payload_hash      text NOT NULL,
    created_by_type   actor_type NOT NULL DEFAULT 'USER',
    created_by_id     uuid NOT NULL,
    approved_by       uuid REFERENCES users(user_id),
    created_at        timestamptz NOT NULL DEFAULT now(),
    updated_at        timestamptz NOT NULL DEFAULT now(),
    CHECK (from_kind <> to_kind OR from_id <> to_id)
);
CREATE INDEX ix_rel_from ON knowledge_relationships(organization_id, from_kind, from_id) WHERE status = 'APPROVED';
CREATE INDEX ix_rel_to   ON knowledge_relationships(organization_id, to_kind, to_id)   WHERE status = 'APPROVED';
```

## 9. Governance

```sql
CREATE TABLE reviews (
    review_id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id     uuid NOT NULL REFERENCES organizations(organization_id) ON DELETE RESTRICT,
    target_type         review_target NOT NULL,
    target_id           uuid NOT NULL,
    revision_id         uuid REFERENCES knowledge_revisions(revision_id),
    content_hash        text NOT NULL,
    hash_algorithm      text NOT NULL DEFAULT 'SHA-256',
    canonicalization_version text NOT NULL DEFAULT 'CH-CANON-v1',
    decision            review_decision NOT NULL,
    reviewer_id         uuid NOT NULL REFERENCES users(user_id),
    reviewer_role       text NOT NULL,
    decision_context    jsonb NOT NULL DEFAULT '{}'::jsonb,
    comments            text,
    signature           text,
    created_at          timestamptz NOT NULL DEFAULT now(),
    CHECK (target_type <> 'KNOWLEDGE_REVISION' OR revision_id IS NOT NULL)
);
CREATE UNIQUE INDEX uq_approve_per_hash ON reviews(target_type, target_id, content_hash, reviewer_id)
    WHERE decision = 'APPROVE';

-- Review task state is deliberately separate from the immutable review record.
CREATE TABLE review_tasks (
    review_task_id    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id   uuid NOT NULL REFERENCES organizations(organization_id) ON DELETE RESTRICT,
    target_type       review_target NOT NULL,
    target_id         uuid NOT NULL,
    revision_id       uuid REFERENCES knowledge_revisions(revision_id),
    content_hash      text NOT NULL,
    workspace_id      uuid REFERENCES workspaces(workspace_id),
    status            text NOT NULL DEFAULT 'CREATED'
        CHECK (status IN ('CREATED','ASSIGNED','IN_PROGRESS','DECIDED','CANCELLED')),
    assignee_user_id  uuid REFERENCES users(user_id),
    escalation_level  integer NOT NULL DEFAULT 0,
    escalated_at      timestamptz,
    priority          integer NOT NULL DEFAULT 0,
    due_at            timestamptz,
    review_id         uuid REFERENCES reviews(review_id),
    created_at        timestamptz NOT NULL DEFAULT now(),
    updated_at        timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT decided_has_review CHECK (status <> 'DECIDED' OR review_id IS NOT NULL)
);
CREATE INDEX ix_review_tasks_queue ON review_tasks(organization_id, status, priority DESC, created_at)
    WHERE status IN ('CREATED','ASSIGNED','IN_PROGRESS');

CREATE TABLE verification_policies (
    policy_id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id   uuid NOT NULL REFERENCES organizations(organization_id) ON DELETE RESTRICT,
    workspace_id      uuid REFERENCES workspaces(workspace_id),
    knowledge_type    knowledge_type,
    category          text,
    trigger_mode      text NOT NULL CHECK (trigger_mode IN ('NEVER','PERIODIC','ON_SOURCE_CHANGE','ON_EXPIRY')),
    interval_days     integer CHECK (interval_days IS NULL OR interval_days > 0),
    grace_days        integer NOT NULL DEFAULT 0 CHECK (grace_days >= 0),
    min_authority     authority_level,
    enabled           boolean NOT NULL DEFAULT true,
    created_by        uuid NOT NULL REFERENCES users(user_id),
    created_at        timestamptz NOT NULL DEFAULT now(),
    updated_at        timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE verification_runs (
    verification_run_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id   uuid NOT NULL REFERENCES organizations(organization_id) ON DELETE RESTRICT,
    policy_id         uuid REFERENCES verification_policies(policy_id),
    revision_id       uuid NOT NULL REFERENCES knowledge_revisions(revision_id),
    revision_hash     text NOT NULL,
    evidence_hashes   jsonb NOT NULL DEFAULT '[]'::jsonb,
    outcome           verification_outcome NOT NULL,
    triggered_by_type actor_type NOT NULL,
    triggered_by_id   uuid NOT NULL,
    details           jsonb NOT NULL DEFAULT '{}'::jsonb,
    checked_at        timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE conflicts (
    conflict_id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id   uuid NOT NULL REFERENCES organizations(organization_id) ON DELETE RESTRICT,
    kind              conflict_kind NOT NULL,
    status            conflict_status NOT NULL DEFAULT 'OPEN',
    involved_claim_ids uuid[] NOT NULL DEFAULT '{}',
    involved_revision_ids uuid[] NOT NULL DEFAULT '{}',
    detected_by       actor_type NOT NULL,
    detected_by_id    uuid,
    detection_method  text NOT NULL CHECK (detection_method IN ('RULE','LLM','HUMAN')),
    description       text,
    payload_hash      text NOT NULL,
    resolution_note   text,
    resolved_by       uuid REFERENCES users(user_id),
    created_at        timestamptz NOT NULL DEFAULT now(),
    resolved_at       timestamptz
);
CREATE INDEX ix_conflicts_open ON conflicts(organization_id, kind) WHERE status = 'OPEN';

CREATE TABLE idempotency_keys (
    organization_id   uuid NOT NULL REFERENCES organizations(organization_id) ON DELETE RESTRICT,
    actor_type        actor_type NOT NULL,
    actor_id          uuid NOT NULL,
    idem_key          text NOT NULL CHECK (length(idem_key) BETWEEN 1 AND 200),
    operation         text NOT NULL,
    request_fingerprint text NOT NULL,
    response_json     jsonb,
    response_status   integer,
    status            text NOT NULL CHECK (status IN ('IN_PROGRESS','COMPLETED','FAILED')),
    created_at        timestamptz NOT NULL DEFAULT now(),
    expires_at        timestamptz NOT NULL,
    PRIMARY KEY (organization_id, actor_type, actor_id, idem_key)
);

CREATE TABLE erasure_requests (
    erasure_request_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id   uuid NOT NULL REFERENCES organizations(organization_id) ON DELETE RESTRICT,
    subject_user_id   uuid NOT NULL REFERENCES users(user_id),
    requested_by      uuid NOT NULL REFERENCES users(user_id),
    status            erasure_status NOT NULL DEFAULT 'REQUESTED',
    scope             jsonb NOT NULL,
    legal_hold        boolean NOT NULL DEFAULT false,
    reviewed_by       uuid REFERENCES users(user_id),
    key_destroyed_at  timestamptz,
    executed_at       timestamptz,
    created_at        timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE notifications (
    notification_id   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id   uuid NOT NULL REFERENCES organizations(organization_id) ON DELETE RESTRICT,
    recipient_user_id uuid NOT NULL REFERENCES users(user_id),
    kind              text NOT NULL,
    target_type       text NOT NULL,
    target_id         uuid NOT NULL,
    payload           jsonb NOT NULL DEFAULT '{}'::jsonb,
    read_at           timestamptz,
    created_at        timestamptz NOT NULL DEFAULT now()
);
-- P0-006: date_trunc is not IMMUTABLE. Deduplication is application-level
-- until an immutable generated day bucket is introduced.
CREATE INDEX ix_notifications_inbox ON notifications(organization_id, recipient_user_id, created_at DESC) WHERE read_at IS NULL;
```

## 10. Jobs, audit and derived structures

```sql
CREATE TABLE jobs (
    job_id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id   uuid NOT NULL REFERENCES organizations(organization_id) ON DELETE RESTRICT,
    kind              text NOT NULL,
    payload           jsonb NOT NULL DEFAULT '{}'::jsonb,
    idempotency_key   text NOT NULL,
    status            job_status NOT NULL DEFAULT 'QUEUED',
    run_after         timestamptz NOT NULL DEFAULT now(),
    attempts          integer NOT NULL DEFAULT 0,
    max_attempts      integer NOT NULL DEFAULT 5,
    failure_class     text CHECK (failure_class IN ('TRANSIENT','TERMINAL')),
    lease_owner       text,
    lease_expires_at  timestamptz,
    last_error        text,
    cancelled_at      timestamptz,
    created_at        timestamptz NOT NULL DEFAULT now(),
    finished_at       timestamptz,
    UNIQUE (organization_id, kind, idempotency_key)
);
CREATE INDEX ix_jobs_claim ON jobs(status, run_after) WHERE status = 'QUEUED';

CREATE TABLE job_runs (
    job_run_id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id   uuid NOT NULL REFERENCES organizations(organization_id) ON DELETE RESTRICT,
    job_id            uuid NOT NULL REFERENCES jobs(job_id) ON DELETE RESTRICT,
    attempt           integer NOT NULL,
    lease_owner       text NOT NULL,
    started_at        timestamptz NOT NULL DEFAULT now(),
    finished_at       timestamptz,
    outcome           text CHECK (outcome IN ('SUCCESS','FAILURE','CANCELLED','LEASE_EXPIRED')),
    error             text,
    UNIQUE (job_id, attempt)
);

CREATE TABLE audit_events (
    seq               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    event_id          uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
    organization_id   uuid NOT NULL REFERENCES organizations(organization_id) ON DELETE RESTRICT,
    occurred_at       timestamptz NOT NULL DEFAULT now(),
    actor_type        actor_type NOT NULL,
    actor_id          uuid NOT NULL,
    on_behalf_of_type actor_type,
    on_behalf_of_id   uuid,
    action            text NOT NULL,
    target_type       text NOT NULL,
    target_id         uuid,
    before_hash       text,
    after_hash        text,
    metadata          jsonb NOT NULL DEFAULT '{}'::jsonb,   -- no plaintext sensitive content
    request_id        uuid,
    prev_hash         text NOT NULL,
    event_hash        text NOT NULL
);
CREATE INDEX ix_audit_org_time ON audit_events(organization_id, occurred_at DESC);

CREATE TABLE outbox_events (
    outbox_id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id   uuid NOT NULL REFERENCES organizations(organization_id) ON DELETE RESTRICT,
    aggregate_type    text NOT NULL,
    aggregate_id      uuid NOT NULL,
    event_type        text NOT NULL,
    payload           jsonb NOT NULL DEFAULT '{}'::jsonb,
    published_at      timestamptz,
    attempts          integer NOT NULL DEFAULT 0,
    created_at        timestamptz NOT NULL DEFAULT now()
);

-- Phase 7 artifact. Defined here for completeness; do not create in the MVP.
/*
CREATE TABLE knowledge_embeddings (
    embedding_id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id   uuid NOT NULL REFERENCES organizations(organization_id),
    workspace_id      uuid NOT NULL REFERENCES workspaces(workspace_id),
    revision_id       uuid NOT NULL REFERENCES knowledge_revisions(revision_id),
    model             text NOT NULL,
    embedding         vector(1536) NOT NULL,
    created_at        timestamptz NOT NULL DEFAULT now(),
    UNIQUE (revision_id, model)
);
-- When created: ENABLE/FORCE RLS with organization_id = current_org_id() AND
-- can_read_workspace(workspace_id). HNSW/IVF only after 07 §10 tests pass.
*/
```

## 11. Transaction context and authorization helpers

```sql
CREATE OR REPLACE FUNCTION current_org_id() RETURNS uuid AS $$
  SELECT nullif(current_setting('app.organization_id', true), '')::uuid;
$$ LANGUAGE sql STABLE;

CREATE OR REPLACE FUNCTION current_actor_type() RETURNS actor_type AS $$
  SELECT nullif(current_setting('app.actor_type', true), '')::actor_type;
$$ LANGUAGE sql STABLE;

CREATE OR REPLACE FUNCTION current_actor_id() RETURNS uuid AS $$
  SELECT nullif(current_setting('app.actor_id', true), '')::uuid;
$$ LANGUAGE sql STABLE;

CREATE OR REPLACE FUNCTION current_workspace_id() RETURNS uuid AS $$
  SELECT nullif(current_setting('app.workspace_id', true), '')::uuid;
$$ LANGUAGE sql STABLE;

-- Identity is asserted by the API from a verified credential. Permissions are
-- always derived from database state, never from a client-supplied setting.
-- SYSTEM actor_type is only trusted when an internal hook also sets
-- app.system_hook='on'; a client credential can never do this.
CREATE OR REPLACE FUNCTION is_system_hook() RETURNS boolean AS $$
  SELECT current_actor_type() = 'SYSTEM'
     AND coalesce(current_setting('app.system_hook', true),'') = 'on'; -- P0-009
$$ LANGUAGE sql STABLE;

CREATE OR REPLACE FUNCTION is_org_member(p_org uuid) RETURNS boolean AS $$
  SELECT is_system_hook() OR EXISTS (
    SELECT 1 FROM organization_members m
    WHERE m.organization_id = p_org AND m.user_id = current_actor_id()
      AND m.revoked_at IS NULL
      AND current_actor_type() IN ('USER','AGENT','SERVICE')
  );
$$ LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public;

CREATE OR REPLACE FUNCTION can_read_workspace(p_ws uuid) RETURNS boolean AS $$
  SELECT CASE
    WHEN is_system_hook() THEN true
    WHEN current_actor_type() = 'SERVICE' THEN true  -- tenant scope still enforced by RLS
    WHEN p_ws IS NULL THEN false
    ELSE EXISTS (
      SELECT 1 FROM workspaces w
      WHERE w.workspace_id = p_ws
        AND w.organization_id = current_org_id()
        AND (
             (w.visibility = 'ORGANIZATION' AND is_org_member(w.organization_id))
          OR (w.visibility = 'WORKSPACE' AND EXISTS (
                SELECT 1 FROM workspace_members wm
                WHERE wm.workspace_id = p_ws AND wm.user_id = current_actor_id()
                  AND wm.revoked_at IS NULL))
          OR (w.kind = 'PERSONAL' AND w.owner_user_id = current_actor_id())
          OR (current_actor_type() = 'AGENT' AND EXISTS (
                SELECT 1 FROM access_grants g
                WHERE g.agent_id = current_actor_id() AND g.workspace_id = p_ws
                  AND g.revoked_at IS NULL AND (g.expires_at IS NULL OR g.expires_at > now())))
        )
    )
  END;
$$ LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public;

-- Default deny. An exception requires an OWNER actor and an explicit org setting.
CREATE OR REPLACE FUNCTION self_approval_allowed(p_org uuid) RETURNS boolean AS $$
  SELECT coalesce((settings->>'allowHumanSelfApproval')::boolean, false)
     AND EXISTS (SELECT 1 FROM organizations WHERE organization_id = p_org)
     AND EXISTS (SELECT 1 FROM organization_members
                 WHERE organization_id = p_org AND user_id = current_actor_id()
                   AND role = 'OWNER' AND revoked_at IS NULL)
  FROM organizations WHERE organization_id = p_org;
$$ LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public;

CREATE OR REPLACE FUNCTION has_permission(p_permission text, p_ws uuid DEFAULT NULL) RETURNS boolean AS $$
  SELECT CASE current_actor_type()
    WHEN 'SYSTEM' THEN is_system_hook()
      AND p_permission = ANY(ARRAY['read','search','create','propose','review','audit','export'])
    WHEN 'USER' THEN coalesce(
      (SELECT p_permission = ANY(CASE wm.role
            WHEN 'WORKSPACE_ADMIN' THEN ARRAY['read','search','create','propose','review','approve','curate','export']
            WHEN 'CURATOR'         THEN ARRAY['read','search','create','propose','review','approve','curate','export']
            WHEN 'REVIEWER'        THEN ARRAY['read','search','review','approve','export']
            WHEN 'CONTRIBUTOR'     THEN ARRAY['read','search','create','propose']
            ELSE ARRAY['read','search'] END)
       FROM workspace_members wm
       WHERE wm.workspace_id = p_ws AND wm.user_id = current_actor_id()
         AND wm.revoked_at IS NULL),
      (SELECT p_permission = ANY(CASE om.role
            WHEN 'OWNER'       THEN ARRAY['read','search','create','propose','review','approve','quarantine','release','curate','manage_policy','manage_integration','revoke','audit','export','erase','delete']
            WHEN 'ADMIN'       THEN ARRAY['read','search','create','propose','review','approve','quarantine','release','curate','manage_policy','manage_integration','revoke','audit','export','erase']
            WHEN 'CURATOR'     THEN ARRAY['read','search','create','propose','review','approve','quarantine','curate','export']
            WHEN 'REVIEWER'    THEN ARRAY['read','search','review','approve','quarantine','release','export']
            WHEN 'CONTRIBUTOR' THEN ARRAY['read','search','create','propose','review']
            ELSE ARRAY['read','search'] END)
       FROM organization_members om
       WHERE om.organization_id = current_org_id() AND om.user_id = current_actor_id()
         AND om.revoked_at IS NULL),
      false)
    WHEN 'AGENT' THEN EXISTS (
      SELECT 1 FROM agents a
      JOIN agent_credentials c ON c.agent_id = a.agent_id
        AND c.revoked_at IS NULL AND c.expires_at > now()
      JOIN access_grants g ON g.agent_id = a.agent_id
        AND g.revoked_at IS NULL AND (g.expires_at IS NULL OR g.expires_at > now())
      WHERE a.agent_id = current_actor_id() AND a.organization_id = current_org_id()
        AND a.status = 'ACTIVE'
        AND (g.workspace_id IS NULL OR g.workspace_id = p_ws)
        AND p_permission <> ALL (ARRAY['approve','quarantine','release','revoke','erase','delete','audit','manage_policy'])
        AND p_permission = ANY (ARRAY(SELECT jsonb_array_elements_text(g.permissions)))
    )
    WHEN 'SERVICE' THEN EXISTS (
      SELECT 1 FROM service_grants g
      WHERE g.service_principal = current_setting('app.service_principal', true)
        AND g.organization_id = current_org_id()
        AND (g.expires_at IS NULL OR g.expires_at > now())
        AND (g.workspace_id IS NULL OR g.workspace_id = p_ws)
        AND p_permission <> ALL (ARRAY['approve','quarantine','release','revoke','erase','delete','audit','manage_policy'])
        AND p_permission = ANY (ARRAY(SELECT jsonb_array_elements_text(g.permissions)))
    )
    ELSE false
  END;
$$ LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public;

-- Parent-workspace visibility for tables that do not carry workspace_id directly.
CREATE OR REPLACE FUNCTION can_read_agent(p_agent uuid) RETURNS boolean AS $$
  SELECT EXISTS (
    SELECT 1 FROM agents a WHERE a.agent_id = p_agent
      AND a.organization_id = current_org_id()
      AND ( (current_actor_type() = 'AGENT' AND current_actor_id() = p_agent)
         OR (current_actor_type() = 'USER' AND (a.owner_user_id = current_actor_id()
                                                OR has_permission('revoke')))
         OR current_actor_type() IN ('SERVICE','SYSTEM') OR is_system_hook())
  );
$$ LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public;

CREATE OR REPLACE FUNCTION is_personal_workspace(p_ws uuid) RETURNS boolean AS $$
  SELECT EXISTS (SELECT 1 FROM workspaces WHERE workspace_id = p_ws AND kind = 'PERSONAL');
$$ LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public;

CREATE OR REPLACE FUNCTION can_read_revision(p_revision uuid) RETURNS boolean AS $$
  SELECT EXISTS (
    SELECT 1 FROM knowledge_items i JOIN knowledge_revisions r ON r.knowledge_id = i.knowledge_id
    WHERE r.revision_id = p_revision AND i.organization_id = current_org_id()
      AND can_read_workspace(i.workspace_id)
  );
$$ LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public;

CREATE OR REPLACE FUNCTION can_read_target(p_kind text, p_id uuid) RETURNS boolean AS $$
  SELECT CASE p_kind
    WHEN 'KNOWLEDGE_REVISION' THEN can_read_revision(p_id)
    WHEN 'CLAIM' THEN can_read_revision((SELECT revision_id FROM knowledge_claims WHERE claim_id = p_id))
    WHEN 'EVIDENCE' THEN can_read_revision((SELECT revision_id FROM knowledge_evidence WHERE evidence_id = p_id))
    WHEN 'ENTITY_LINK' THEN can_read_revision((SELECT revision_id FROM knowledge_entity_links WHERE link_id = p_id))
    WHEN 'VERIFICATION_RUN' THEN can_read_revision((SELECT revision_id FROM verification_runs WHERE verification_run_id = p_id))
    WHEN 'RELATIONSHIP' THEN (
      SELECT (can_read_target(from_kind::text, from_id) AND can_read_target(to_kind::text, to_id)) -- P0-007)
      FROM knowledge_relationships WHERE relationship_id = p_id)
    WHEN 'REVIEW' THEN coalesce(can_read_revision((SELECT revision_id FROM reviews WHERE review_id = p_id)), has_permission('audit'))
    WHEN 'REVIEW_TASK' THEN coalesce(can_read_revision((SELECT revision_id FROM review_tasks WHERE review_task_id = p_id)), has_permission('review'))
    WHEN 'ENTITY_MERGE' THEN has_permission('curate')
    WHEN 'ENTITY_SPLIT' THEN has_permission('curate')
    WHEN 'ERASURE' THEN has_permission('erase') OR EXISTS (SELECT 1 FROM erasure_requests WHERE erasure_request_id = p_id AND subject_user_id = current_actor_id())
    ELSE has_permission('audit')
  END;
$$ LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public;

-- Follow merge chains so historical entity references resolve to the survivor.
CREATE OR REPLACE FUNCTION canonical_entity_id(p_entity uuid) RETURNS uuid AS $$
  WITH RECURSIVE chain(id, n) AS (
    SELECT p_entity, 0
    UNION ALL
    SELECT e.merged_into_id, c.n + 1
    FROM entities e JOIN chain c ON e.entity_id = c.id
    WHERE e.merged_into_id IS NOT NULL AND c.n < 32
  )
  SELECT id FROM chain WHERE n = (SELECT max(n) FROM chain);
$$ LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public;
```

## 12. Immutability and audit triggers

```sql
CREATE OR REPLACE FUNCTION forbid_all_mutations() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'delete not allowed on %.%', TG_TABLE_SCHEMA, TG_TABLE_NAME;
  END IF;
  RAISE EXCEPTION 'update not allowed on %.%', TG_TABLE_SCHEMA, TG_TABLE_NAME;
END $$ LANGUAGE plpgsql;

-- Triggers accept a list of columns whose change is forbidden; other columns
-- (typically status) may change through the documented helper functions.
CREATE OR REPLACE FUNCTION guard_immutable_columns() RETURNS trigger AS $$
DECLARE col text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'delete not allowed on %', TG_TABLE_NAME;
  END IF;
  FOREACH col IN ARRAY TG_ARGV LOOP
    IF to_jsonb(OLD) -> col IS DISTINCT FROM to_jsonb(NEW) -> col THEN
      RAISE EXCEPTION 'column % of % is immutable', col, TG_TABLE_NAME;
    END IF;
  END LOOP;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER trg_source_rev_immutable BEFORE UPDATE OR DELETE ON source_revisions
  FOR EACH ROW EXECUTE FUNCTION guard_immutable_columns(
    'source_id','revision_number','raw_content_hash','normalization_version',
    'raw_locator','mime_type','byte_size','extracted_text_hash','fetched_at');
CREATE TRIGGER trg_revision_immutable BEFORE UPDATE OR DELETE ON knowledge_revisions
  FOR EACH ROW EXECUTE FUNCTION guard_immutable_columns(
    'knowledge_id','revision_number','title','content','structured','language',
    'valid_from','valid_until','content_hash','hash_algorithm',
    'canonicalization_version','created_by_type','created_by_id','recorded_at',
    'proposal_key');
CREATE TRIGGER trg_claim_immutable BEFORE UPDATE OR DELETE ON knowledge_claims
  FOR EACH ROW EXECUTE FUNCTION forbid_all_mutations();
CREATE TRIGGER trg_review_immutable BEFORE UPDATE OR DELETE ON reviews
  FOR EACH ROW EXECUTE FUNCTION forbid_all_mutations();
CREATE TRIGGER trg_verification_immutable BEFORE UPDATE OR DELETE ON verification_runs
  FOR EACH ROW EXECUTE FUNCTION forbid_all_mutations();
CREATE TRIGGER trg_audit_immutable BEFORE UPDATE OR DELETE ON audit_events
  FOR EACH ROW EXECUTE FUNCTION forbid_all_mutations();
CREATE TRIGGER trg_jobrun_immutable BEFORE UPDATE OR DELETE ON job_runs
  FOR EACH ROW EXECUTE FUNCTION forbid_all_mutations();

CREATE OR REPLACE FUNCTION guard_credential_overlap() RETURNS trigger AS $$
BEGIN
  IF NEW.revoked_at IS NULL AND EXISTS (
    SELECT 1 FROM agent_credentials c
    WHERE c.agent_id = NEW.agent_id AND c.credential_id <> NEW.credential_id
      AND c.revoked_at IS NULL AND c.expires_at > now()
      AND c.created_at < now() - interval '24 hours') THEN
    RAISE EXCEPTION 'credential overlap window exceeds 24 hours';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER trg_credential_overlap BEFORE INSERT OR UPDATE ON agent_credentials
  FOR EACH ROW EXECUTE FUNCTION guard_credential_overlap();

CREATE OR REPLACE FUNCTION touch_updated_at() RETURNS trigger AS $$
BEGIN NEW.updated_at = now(); RETURN NEW; END $$ LANGUAGE plpgsql;
CREATE TRIGGER trg_touch_organizations BEFORE UPDATE ON organizations FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE TRIGGER trg_touch_users BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE TRIGGER trg_touch_workspaces BEFORE UPDATE ON workspaces FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE TRIGGER trg_touch_sources BEFORE UPDATE ON sources FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE TRIGGER trg_touch_integrations BEFORE UPDATE ON integrations FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE TRIGGER trg_touch_agents BEFORE UPDATE ON agents FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE TRIGGER trg_touch_entities BEFORE UPDATE ON entities FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE TRIGGER trg_touch_items BEFORE UPDATE ON knowledge_items FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE TRIGGER trg_touch_relationships BEFORE UPDATE ON knowledge_relationships FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE TRIGGER trg_touch_policies BEFORE UPDATE ON verification_policies FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE TRIGGER trg_touch_review_tasks BEFORE UPDATE ON review_tasks FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- Guard the approved pointer: only the approval helper may change it.
CREATE OR REPLACE FUNCTION guard_current_revision() RETURNS trigger AS $$
BEGIN
  IF NEW.current_revision_id IS DISTINCT FROM OLD.current_revision_id
     AND current_setting('app.approval_helper', true) <> 'on' THEN
    RAISE EXCEPTION 'current_revision_id may only change via approve_revision()';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER trg_guard_current_revision BEFORE UPDATE ON knowledge_items
  FOR EACH ROW EXECUTE FUNCTION guard_current_revision();

-- Hash-chained audit. Serialize per organization to avoid prev_hash races.
CREATE OR REPLACE FUNCTION write_audit_event() RETURNS trigger AS $$
DECLARE prev text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('audit:' || NEW.organization_id::text));
  SELECT event_hash INTO prev FROM audit_events
   WHERE organization_id = NEW.organization_id ORDER BY seq DESC LIMIT 1;
  NEW.prev_hash := coalesce(prev, repeat('0',64));
  NEW.event_hash := encode(                                    -- P0-008
      digest(convert_to(
        NEW.prev_hash || '|' ||
        encode(digest(convert_to((to_jsonb(NEW) - 'event_hash' - 'prev_hash')::text, 'UTF8'), 'sha256'), 'hex'),
        'UTF8'), 'sha256'),
      'hex');
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER trg_audit_chain BEFORE INSERT ON audit_events
  FOR EACH ROW EXECUTE FUNCTION write_audit_event();

-- Audit metadata may never contain sensitive plaintext keys.
CREATE OR REPLACE FUNCTION guard_audit_metadata() RETURNS trigger AS $$
DECLARE k text;
BEGIN
  FOREACH k IN ARRAY ARRAY['content','quote','email','body','text','token','secret','payload','note','description']
  LOOP
    IF NEW.metadata ? k THEN
      RAISE EXCEPTION 'audit metadata key % is prohibited', k;
    END IF;
  END LOOP;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER trg_audit_metadata BEFORE INSERT OR UPDATE ON audit_events
  FOR EACH ROW EXECUTE FUNCTION guard_audit_metadata();
```

## 13. Row-level security

```sql
-- Enable and force on every tenant table (listed once; apply to all tables in §4–§10
-- except audit_events, which has a dedicated policy).
ALTER TABLE audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_events FORCE  ROW LEVEL SECURITY;
ALTER TABLE organizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE organizations FORCE  ROW LEVEL SECURITY;
ALTER TABLE users ENABLE ROW LEVEL SECURITY;  -- P0-001
ALTER TABLE users FORCE  ROW LEVEL SECURITY;
ALTER TABLE organization_members ENABLE ROW LEVEL SECURITY;  -- P0-001
ALTER TABLE organization_members FORCE  ROW LEVEL SECURITY;
ALTER TABLE workspaces ENABLE ROW LEVEL SECURITY;  -- P0-001
ALTER TABLE workspaces FORCE  ROW LEVEL SECURITY;
ALTER TABLE workspace_members ENABLE ROW LEVEL SECURITY;  -- P0-001
ALTER TABLE workspace_members FORCE  ROW LEVEL SECURITY;
ALTER TABLE agents ENABLE ROW LEVEL SECURITY;  -- P0-001
ALTER TABLE agents FORCE  ROW LEVEL SECURITY;
ALTER TABLE agent_credentials ENABLE ROW LEVEL SECURITY;  -- P0-001
ALTER TABLE agent_credentials FORCE  ROW LEVEL SECURITY;
ALTER TABLE access_grants ENABLE ROW LEVEL SECURITY;  -- P0-001
ALTER TABLE access_grants FORCE  ROW LEVEL SECURITY;
ALTER TABLE service_grants ENABLE ROW LEVEL SECURITY;  -- P0-001
ALTER TABLE service_grants FORCE  ROW LEVEL SECURITY;
ALTER TABLE usage_counters ENABLE ROW LEVEL SECURITY;  -- P0-001
ALTER TABLE usage_counters FORCE  ROW LEVEL SECURITY;
ALTER TABLE integrations ENABLE ROW LEVEL SECURITY;  -- P0-001
ALTER TABLE integrations FORCE  ROW LEVEL SECURITY;
ALTER TABLE sources ENABLE ROW LEVEL SECURITY;  -- P0-001
ALTER TABLE sources FORCE  ROW LEVEL SECURITY;
ALTER TABLE source_revisions ENABLE ROW LEVEL SECURITY;  -- P0-001
ALTER TABLE source_revisions FORCE  ROW LEVEL SECURITY;
ALTER TABLE entities ENABLE ROW LEVEL SECURITY;  -- P0-001
ALTER TABLE entities FORCE  ROW LEVEL SECURITY;
ALTER TABLE entity_aliases ENABLE ROW LEVEL SECURITY;  -- P0-001
ALTER TABLE entity_aliases FORCE  ROW LEVEL SECURITY;
ALTER TABLE entity_resolution_candidates ENABLE ROW LEVEL SECURITY;  -- P0-001
ALTER TABLE entity_resolution_candidates FORCE  ROW LEVEL SECURITY;
ALTER TABLE unresolved_aliases ENABLE ROW LEVEL SECURITY;  -- P0-001
ALTER TABLE unresolved_aliases FORCE  ROW LEVEL SECURITY;
ALTER TABLE entity_merges ENABLE ROW LEVEL SECURITY;  -- P0-001
ALTER TABLE entity_merges FORCE  ROW LEVEL SECURITY;
ALTER TABLE entity_splits ENABLE ROW LEVEL SECURITY;  -- P0-001
ALTER TABLE entity_splits FORCE  ROW LEVEL SECURITY;
ALTER TABLE knowledge_items ENABLE ROW LEVEL SECURITY;  -- P0-001
ALTER TABLE knowledge_items FORCE  ROW LEVEL SECURITY;
ALTER TABLE knowledge_revisions ENABLE ROW LEVEL SECURITY;  -- P0-001
ALTER TABLE knowledge_revisions FORCE  ROW LEVEL SECURITY;
ALTER TABLE knowledge_entity_links ENABLE ROW LEVEL SECURITY;  -- P0-001
ALTER TABLE knowledge_entity_links FORCE  ROW LEVEL SECURITY;
ALTER TABLE knowledge_claims ENABLE ROW LEVEL SECURITY;  -- P0-001
ALTER TABLE knowledge_claims FORCE  ROW LEVEL SECURITY;
ALTER TABLE knowledge_evidence ENABLE ROW LEVEL SECURITY;  -- P0-001
ALTER TABLE knowledge_evidence FORCE  ROW LEVEL SECURITY;
ALTER TABLE knowledge_relationships ENABLE ROW LEVEL SECURITY;  -- P0-001
ALTER TABLE knowledge_relationships FORCE  ROW LEVEL SECURITY;
ALTER TABLE reviews ENABLE ROW LEVEL SECURITY;  -- P0-001
ALTER TABLE reviews FORCE  ROW LEVEL SECURITY;
ALTER TABLE review_tasks ENABLE ROW LEVEL SECURITY;  -- P0-001
ALTER TABLE review_tasks FORCE  ROW LEVEL SECURITY;
ALTER TABLE verification_policies ENABLE ROW LEVEL SECURITY;  -- P0-001
ALTER TABLE verification_policies FORCE  ROW LEVEL SECURITY;
ALTER TABLE verification_runs ENABLE ROW LEVEL SECURITY;  -- P0-001
ALTER TABLE verification_runs FORCE  ROW LEVEL SECURITY;
ALTER TABLE conflicts ENABLE ROW LEVEL SECURITY;  -- P0-001
ALTER TABLE conflicts FORCE  ROW LEVEL SECURITY;
ALTER TABLE idempotency_keys ENABLE ROW LEVEL SECURITY;  -- P0-001
ALTER TABLE idempotency_keys FORCE  ROW LEVEL SECURITY;
ALTER TABLE erasure_requests ENABLE ROW LEVEL SECURITY;  -- P0-001
ALTER TABLE erasure_requests FORCE  ROW LEVEL SECURITY;
ALTER TABLE notifications ENABLE ROW LEVEL SECURITY;  -- P0-001
ALTER TABLE notifications FORCE  ROW LEVEL SECURITY;
ALTER TABLE jobs ENABLE ROW LEVEL SECURITY;  -- P0-001
ALTER TABLE jobs FORCE  ROW LEVEL SECURITY;
ALTER TABLE job_runs ENABLE ROW LEVEL SECURITY;  -- P0-001
ALTER TABLE job_runs FORCE  ROW LEVEL SECURITY;
ALTER TABLE outbox_events ENABLE ROW LEVEL SECURITY;  -- P0-001
ALTER TABLE outbox_events FORCE  ROW LEVEL SECURITY;

CREATE POLICY p_org ON organizations USING (organization_id = current_org_id());
CREATE POLICY p_users ON users USING (organization_id = current_org_id());
CREATE POLICY p_org_members ON organization_members USING (organization_id = current_org_id());
CREATE POLICY p_ws ON workspaces USING (
  organization_id = current_org_id() AND can_read_workspace(workspace_id));
CREATE POLICY p_ws_members ON workspace_members USING (
  organization_id = current_org_id() AND can_read_workspace(workspace_id));
CREATE POLICY p_agents ON agents USING (organization_id = current_org_id() AND can_read_agent(agent_id));
CREATE POLICY p_credentials ON agent_credentials USING (organization_id = current_org_id() AND can_read_agent(agent_id));
CREATE POLICY p_grants ON access_grants USING (organization_id = current_org_id() AND can_read_agent(agent_id));
CREATE POLICY p_service_grants ON service_grants USING (
  organization_id = current_org_id() AND (has_permission('audit') OR is_system_hook()));
CREATE POLICY p_usage ON usage_counters USING (organization_id = current_org_id() AND can_read_agent(agent_id));
CREATE POLICY p_integrations ON integrations USING (organization_id = current_org_id() AND has_permission('manage_integration'));
CREATE POLICY p_sources ON sources USING (
  organization_id = current_org_id() AND can_read_workspace(workspace_id));
CREATE POLICY p_source_revs ON source_revisions USING (
  organization_id = current_org_id() AND EXISTS (
    SELECT 1 FROM sources s WHERE s.source_id = source_id
      AND s.organization_id = current_org_id() AND can_read_workspace(s.workspace_id)));
CREATE POLICY p_entities ON entities USING (
  organization_id = current_org_id() AND (workspace_id IS NULL OR can_read_workspace(workspace_id)));
CREATE POLICY p_aliases ON entity_aliases USING (
  organization_id = current_org_id() AND EXISTS (
    SELECT 1 FROM entities e WHERE e.entity_id = entity_id
      AND e.organization_id = current_org_id()
      AND (e.workspace_id IS NULL OR can_read_workspace(e.workspace_id))));
CREATE POLICY p_res_candidates ON entity_resolution_candidates USING (
  organization_id = current_org_id()
  AND (has_permission('curate') OR can_read_workspace(workspace_id)));
CREATE POLICY p_unresolved ON unresolved_aliases USING (organization_id = current_org_id() AND has_permission('curate'));
CREATE POLICY p_merges ON entity_merges USING (
  organization_id = current_org_id() AND has_permission('curate') AND EXISTS (
    SELECT 1 FROM entities e WHERE e.entity_id = survivor_entity_id
      AND (e.workspace_id IS NULL OR can_read_workspace(e.workspace_id))));
CREATE POLICY p_splits ON entity_splits USING (
  organization_id = current_org_id() AND has_permission('curate') AND EXISTS (
    SELECT 1 FROM entities e WHERE e.entity_id = source_entity_id
      AND (e.workspace_id IS NULL OR can_read_workspace(e.workspace_id))));
CREATE POLICY p_items ON knowledge_items USING (
  organization_id = current_org_id() AND can_read_workspace(workspace_id)
  AND (NOT is_personal_workspace(workspace_id) OR owner_user_id = current_actor_id()));
CREATE POLICY p_revisions ON knowledge_revisions USING (
  organization_id = current_org_id() AND can_read_revision(revision_id));
CREATE POLICY p_entity_links ON knowledge_entity_links USING (organization_id = current_org_id() AND can_read_revision(revision_id));
CREATE POLICY p_claims ON knowledge_claims USING (organization_id = current_org_id() AND can_read_revision(revision_id));
CREATE POLICY p_evidence ON knowledge_evidence USING (organization_id = current_org_id() AND can_read_revision(revision_id));
CREATE POLICY p_relationships ON knowledge_relationships USING (organization_id = current_org_id() AND can_read_target('RELATIONSHIP', relationship_id));
-- P0-010: direct INSERT by an application role is denied by RLS WITH CHECK;
-- reviews are created only by the SECURITY DEFINER create_review() helper.
CREATE POLICY p_reviews ON reviews USING (organization_id = current_org_id() AND can_read_target('REVIEW', review_id));
CREATE POLICY p_review_tasks ON review_tasks USING (organization_id = current_org_id() AND can_read_target('REVIEW_TASK', review_task_id));
CREATE POLICY p_policies ON verification_policies USING (organization_id = current_org_id() AND has_permission('manage_policy'));
CREATE POLICY p_runs ON verification_runs USING (organization_id = current_org_id() AND can_read_target('VERIFICATION_RUN', verification_run_id));
CREATE POLICY p_conflicts ON conflicts USING (organization_id = current_org_id() AND has_permission('review'));
CREATE POLICY p_idem ON idempotency_keys USING (
  organization_id = current_org_id() AND actor_type = current_actor_type()
  AND actor_id = current_actor_id());
CREATE POLICY p_erasure ON erasure_requests USING (
  organization_id = current_org_id()
  AND (subject_user_id = current_actor_id() OR has_permission('erase')));
CREATE POLICY p_notifications ON notifications USING (
  organization_id = current_org_id() AND recipient_user_id = current_actor_id());
CREATE POLICY p_jobs ON jobs USING (
  organization_id = current_org_id()
  AND (current_actor_type() IN ('SERVICE','SYSTEM') OR has_permission('audit')));
CREATE POLICY p_job_runs ON job_runs USING (
  organization_id = current_org_id()
  AND (current_actor_type() IN ('SERVICE','SYSTEM') OR has_permission('audit')));
CREATE POLICY p_outbox ON outbox_events USING (
  organization_id = current_org_id()
  AND (current_actor_type() IN ('SERVICE','SYSTEM') OR has_permission('audit')));
CREATE POLICY p_audit ON audit_events USING (organization_id = current_org_id() AND has_permission('audit'));

-- Administrative read path is explicit, filtered and audited by the application;
-- it does not rely on BYPASSRLS.
```

## 14. Transaction-context protocol (mandatory)

At the start of **every** transaction that touches tenant data, the application MUST execute:

```sql
BEGIN;
SET LOCAL app.organization_id = '<uuid>';
SET LOCAL app.actor_type      = 'USER|AGENT|SERVICE|SYSTEM';
SET LOCAL app.actor_id        = '<uuid>';
SET LOCAL app.workspace_id    = '<uuid or empty>';
SET LOCAL app.request_id      = '<uuid>';
-- SERVICE only: SET LOCAL app.service_principal = '<principal>';
-- Internal hooks only: SET LOCAL app.system_hook = 'on';
-- application work
COMMIT;
```

Rules:

- `SET LOCAL` only. Session-level `SET` is prohibited (pool leak risk, `T-220`).
- On connection checkout assert all context GUCs (`organization_id`, `actor_type`, `actor_id`, `workspace_id`, `request_id`, `service_principal`, `system_hook`) are NULL/off. `app.system_hook` is set only by trusted internal code, never from a client credential.
- Context values come from a verified credential, never from request bodies.
- Background jobs set `actor_type = SERVICE` with a job-specific `actor_id` and an explicit organization; they do not impersonate users.
- The runtime role must not own tables and must not have `BYPASSRLS`.
- Migrations use `app_migrate`; every migration is reviewed and logged (`OPS-008`).

## 15. Views used by retrieval

```sql
CREATE VIEW current_knowledge AS
SELECT i.knowledge_id, i.organization_id, i.workspace_id, i.type, i.status,
       i.authority, i.sharing_state, r.revision_id, r.revision_number,
       r.title, r.content, r.structured, r.language, r.content_hash,
       r.valid_from, r.valid_until, r.recorded_at, r.superseded_at,
       r.verification_state, r.last_verified_at
FROM knowledge_items i
JOIN knowledge_revisions r ON r.revision_id = i.current_revision_id
WHERE r.status = 'APPROVED';

CREATE OR REPLACE FUNCTION language_to_regconfig(p_lang text) RETURNS regconfig AS $$
  SELECT CASE p_lang
    WHEN 'en' THEN 'english'::regconfig
    WHEN 'es' THEN 'spanish'::regconfig
    WHEN 'fr' THEN 'french'::regconfig
    WHEN 'de' THEN 'german'::regconfig
    WHEN 'pt' THEN 'portuguese'::regconfig
    WHEN 'it' THEN 'italian'::regconfig
    ELSE 'simple'::regconfig END;
$$ LANGUAGE sql IMMUTABLE;

CREATE VIEW searchable_knowledge AS
SELECT ck.*,
       to_tsvector(language_to_regconfig(ck.language), ck.title || ' ' || ck.content) AS doc_tsv,
       (SELECT count(*) FROM knowledge_evidence e
         WHERE e.revision_id = ck.revision_id AND e.status = 'ACTIVE') AS active_evidence_count
FROM current_knowledge ck;
-- Search queries must apply the same RLS predicates; views do not bypass RLS.
-- Unknown languages fall back to the 'simple' regconfig.
```

## 16. Table-to-requirement summary

| Table | Serves | Immutability | Retention |
|---|---|---|---|
| `organizations`, `users`, `workspaces`, memberships | `FR-001`–`FR-003` | Identity; attributes mutable | Organization lifetime |
| `agents`, `agent_credentials`, `access_grants`, `usage_counters` | `SEC-009`…`SEC-014`, `SEC-026` | Credentials/auditable | Org lifetime; credentials expire |
| `integrations`, `sources` | `FR-033`…`FR-035` | Identity | Org lifetime |
| `source_revisions` | `INT-019`, `FR-032` | Immutable except `status` | Permanent |
| `entities`, `entity_aliases` | `FR-009`…`FR-014` | Identity; status mutable | Org lifetime |
| `entity_resolution_candidates`, `unresolved_aliases` | `FR-012` | Append-only | Org lifetime |
| `entity_merges`, `entity_splits` | `FR-013`, `FR-014` | Immutable after apply | Permanent |
| `knowledge_items` | `FR-004`, `FR-005` | Identity | Org lifetime |
| `knowledge_revisions` | `INT-002`, `INT-004`, `INT-013` | Content immutable | Permanent |
| `knowledge_entity_links`, `knowledge_claims` | `FR-015`–`FR-017` | Immutable | Permanent |
| `knowledge_evidence` | `FR-019` | Append-only | Permanent |
| `knowledge_relationships` | `FR-020`, `FR-021` | Identity | Org lifetime |
| `reviews` | `INT-003`, `SEC-009` | Immutable | Permanent |
| `review_tasks` | `UX-009`, `UX-010` | Mutable status/assignment | Org lifetime |
| `verification_policies`, `verification_runs` | `OPS-008`, `INT-021` | Runs immutable | Permanent |
| `conflicts` | `FR-025`, `INT-014` | Identity | Org lifetime |
| `idempotency_keys` | `INT-007`, `INT-008` | Append-only | `expires_at` (default 7 days) |
| `erasure_requests` | `FR-045` | Append-only | Legal retention |
| `notifications` | `FR-043` | Append-only | 90 days default |
| `jobs`, `job_runs` | `OPS-001`…`OPS-006` | Runs immutable | 90 days default |
| `audit_events` | `INV-10` | Immutable | `NFR-009` (owner decision) |
| `outbox_events` | Notification delivery | Append-only | 30 days after publish |

## 17. Cross-check checklist (Loop B)

- [ ] Every table in the ER diagram of document 02 exists here.
- [ ] Every foreign key has a canonical target.
- [ ] No mutable field on an immutable table is missing from a trigger argument list.
- [ ] No feature described in documents 04–10 lacks a table.
- [ ] Every tenant table has RLS and a policy.
- [ ] `current_revision_id` circular FK added after both tables exist.
- [ ] Phase 7 embedding table is clearly marked as not created in MVP.

## 18. Phase 0.1 correction map

The first real PostgreSQL execution found that this artifact was not executable as written. Each correction below is marked inline in the DDL with its finding ID. The validation SQL is generated from this corrected artifact; no manual differences are permitted.

| Finding | Section | Correction |
|---|---|---|
| `P0-001` | §13 | Explicit `ENABLE`/`FORCE ROW LEVEL SECURITY` for every tenant table, including `service_grants` and `review_tasks`; previously only two tables were actually covered |
| `P0-002` | §4 | `UNIQUE (organization_id, lower(email))` replaced by a `CHECK` plus a unique expression index |
| `P0-003` | §5 | CHECK constraints cannot contain subqueries; grant denylists now use `jsonb ?` membership tests |
| `P0-004` | §6, §8 | Partial `UNIQUE ... WHERE` table constraints replaced by partial unique indexes |
| `P0-005` | §6, §8 | Trailing commas before `)` removed |
| `P0-006` | §9 | `date_trunc('day', ...)` index removed; not IMMUTABLE. Notification dedupe is application-level until an immutable generated bucket exists |
| `P0-007` | §11 | `can_read_target()` takes `text`; enum endpoints are cast to `::text` |
| `P0-008` | §12 | Audit hash expression rewritten with explicit `convert_to(...,'UTF8')`, `'sha256'` and `encode(...,'hex')` |
| `P0-009` | §11 | `is_system_hook()` uses `coalesce(...,'')` so an unset GUC yields false, not NULL |
| `P0-010` | §9, §13 | `reviews` inserts must go through the SECURITY DEFINER `create_review()` helper; direct application-role INSERT is denied by RLS `WITH CHECK` |

`P0-011` (identity authenticity) is accepted as a threat-model boundary, not fixed here — see `05 §3.6`.

Regeneration rule: `validation/sql/schema.sql` MUST be extracted from this document by the validation script. Any deviation is a defect.
