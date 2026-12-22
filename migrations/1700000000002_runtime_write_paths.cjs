/**
 * Phase 1 forward migration: runtime write paths (charter item 7, 13; AC-3..AC-6, AC-11).
 *
 * Reason (charter §4.2): the frozen baseline schema has RLS policies that only
 * express row visibility. Several legitimate runtime writes are therefore
 * impossible for a non-superuser runtime role:
 *   - knowledge_revisions INSERT: the existing USING policy asks
 *     can_read_revision(NEW.revision_id), and a not-yet-inserted revision is
 *     invisible to its own WITH CHECK subquery.
 *   - review_tasks INSERT: same self-visibility problem.
 *   - reviews INSERT: P0-010 requires the insert to be bound to the exact
 *     revision hash and reviewer identity; the baseline policy has no INSERT
 *     branch at all.
 *   - audit_events INSERT: the baseline SELECT/ALL policy requires the 'audit'
 *     permission, which submitters/reviewers do not hold, so no state change
 *     could be audited. The hash-chain trigger also reads the previous event
 *     as the invoker, which would silently restart the chain per actor.
 *
 * This migration adds permissive INSERT policies that re-state the same
 * authorization rules the application enforces, and makes the audit chain
 * trigger read the true chain head. It does not relax any SELECT policy and
 * does not introduce BYPASSRLS. acceptance test: tests/integration/*.test.ts.
 */

module.exports.up = (pgm) => {
  pgm.sql(`
    -- Runtime may append a pending revision only for a readable item in a
    -- workspace where the actor may propose/create.
    CREATE POLICY p_revisions_insert ON knowledge_revisions FOR INSERT WITH CHECK (
      organization_id = current_org_id()
      AND EXISTS (
        SELECT 1 FROM knowledge_items i
        WHERE i.knowledge_id = knowledge_id
          AND i.organization_id = current_org_id()
          AND can_read_workspace(i.workspace_id)
          AND (has_permission('propose', i.workspace_id) OR has_permission('create', i.workspace_id))
      )
    );

    -- A review task may be opened for a readable revision by its author or by
    -- a reviewer.
    CREATE POLICY p_review_tasks_insert ON review_tasks FOR INSERT WITH CHECK (
      organization_id = current_org_id()
      AND can_read_revision(revision_id)
      AND (workspace_id IS NULL OR can_read_workspace(workspace_id))
      AND (
        has_permission('review', workspace_id)
        OR EXISTS (SELECT 1 FROM knowledge_revisions r
                   WHERE r.revision_id = revision_id AND r.created_by_id = current_actor_id())
      )
    );

    -- P0-010, enforced as an INSERT policy (no BYPASSRLS helper role exists in
    -- this deployment): a review is only insertable by the human reviewer it
    -- names, for a pending revision they can read, with every binding field
    -- copied from that revision, and only for a decision they may make.
    CREATE POLICY p_reviews_insert ON reviews FOR INSERT WITH CHECK (
      organization_id = current_org_id()
      AND current_actor_type() = 'USER'
      AND reviewer_id = current_actor_id()
      AND target_type = 'KNOWLEDGE_REVISION'
      AND revision_id IS NOT NULL
      AND can_read_revision(revision_id)
      AND EXISTS (
        SELECT 1 FROM knowledge_revisions r
        JOIN knowledge_items i ON i.knowledge_id = r.knowledge_id
        WHERE r.revision_id = reviews.revision_id
          AND r.content_hash = reviews.content_hash
          AND r.hash_algorithm = reviews.hash_algorithm
          AND r.canonicalization_version = reviews.canonicalization_version
          AND r.status = 'PENDING_REVIEW'
          AND i.organization_id = current_org_id()
          AND CASE reviews.decision
                WHEN 'APPROVE' THEN
                  has_permission('approve', i.workspace_id)
                  AND (r.created_by_id <> current_actor_id()
                       OR self_approval_allowed(i.organization_id))
                WHEN 'REJECT' THEN
                  has_permission('approve', i.workspace_id) OR has_permission('review', i.workspace_id)
                WHEN 'QUARANTINE' THEN
                  has_permission('quarantine', i.workspace_id)
                WHEN 'RELEASE' THEN
                  has_permission('release', i.workspace_id)
                ELSE false
              END
      )
    );

    -- Audit is append-only. Any runtime actor may append an event attributed
    -- to itself; reads remain restricted by p_audit.
    CREATE POLICY p_audit_insert ON audit_events FOR INSERT WITH CHECK (
      organization_id = current_org_id()
      AND actor_type = current_actor_type()
      AND actor_id = current_actor_id()
    );
    -- The baseline ALL policy lets any audit-permitted actor insert rows.
    -- Attribution must match the verified identity for every insert.
    CREATE POLICY p_audit_insert_attribution ON audit_events AS RESTRICTIVE FOR INSERT WITH CHECK (
      actor_type = current_actor_type() AND actor_id = current_actor_id()
    );

    -- The chain link must not depend on the caller's read permission, or each
    -- actor would fork the chain. The function runs with owner privileges;
    -- reads by clients are still filtered by p_audit.
    CREATE OR REPLACE FUNCTION write_audit_event() RETURNS trigger AS $$
    DECLARE prev text;
    BEGIN
      PERFORM pg_advisory_xact_lock(hashtext('audit:' || NEW.organization_id::text));
      SELECT event_hash INTO prev FROM audit_events
       WHERE organization_id = NEW.organization_id ORDER BY seq DESC LIMIT 1;
      NEW.prev_hash := coalesce(prev, repeat('0',64));
      NEW.event_hash := encode(
          digest(convert_to(
            NEW.prev_hash || '|' ||
            encode(digest(convert_to((to_jsonb(NEW) - 'event_hash' - 'prev_hash')::text, 'UTF8'), 'sha256'), 'hex'),
            'UTF8'), 'sha256'),
          'hex');
      RETURN NEW;
    END $$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;
  `);
};

module.exports.down = (pgm) => {
  pgm.sql(`
    DROP POLICY IF EXISTS p_revisions_insert ON knowledge_revisions;
    DROP POLICY IF EXISTS p_review_tasks_insert ON review_tasks;
    DROP POLICY IF EXISTS p_reviews_insert ON reviews;
    DROP POLICY IF EXISTS p_audit_insert ON audit_events;
    DROP POLICY IF EXISTS p_audit_insert_attribution ON audit_events;
    CREATE OR REPLACE FUNCTION write_audit_event() RETURNS trigger AS $$
    DECLARE prev text;
    BEGIN
      PERFORM pg_advisory_xact_lock(hashtext('audit:' || NEW.organization_id::text));
      SELECT event_hash INTO prev FROM audit_events
       WHERE organization_id = NEW.organization_id ORDER BY seq DESC LIMIT 1;
      NEW.prev_hash := coalesce(prev, repeat('0',64));
      NEW.event_hash := encode(
          digest(convert_to(
            NEW.prev_hash || '|' ||
            encode(digest(convert_to((to_jsonb(NEW) - 'event_hash' - 'prev_hash')::text, 'UTF8'), 'sha256'), 'hex'),
            'UTF8'), 'sha256'),
          'hex');
      RETURN NEW;
    END $$ LANGUAGE plpgsql;
  `);
};
