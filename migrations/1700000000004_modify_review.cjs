/**
 * Phase 1 forward migration: modify review decision (charter item 10).
 *
 * Reason (charter §4.2):
 *   - The review-binding INSERT policy from migration 003 had no MODIFY branch,
 *     so a reviewer could never record a MODIFY decision.
 *   - p_revisions_insert (migration 002) compared the item id to itself inside
 *     the EXISTS subquery (unqualified column shadowed by the inner table), so
 *     it authorized any readable item rather than the item being revised. It
 *     also did not admit reviewers, who are the actors that create a modified
 *     revision. Same shadowing defect in p_review_tasks_insert.
 *
 * The runtime policy still requires a readable item and an explicit role
 * permission; the application additionally requires a pending review task and
 * binds the MODIFY review to the old revision hash.
 *
 * acceptance test: tests/integration/modify_review.test.ts
 */

const REVISIONS_INSERT = `
  CREATE POLICY p_revisions_insert ON knowledge_revisions FOR INSERT WITH CHECK (
    organization_id = current_org_id()
    AND EXISTS (
      SELECT 1 FROM knowledge_items i
      WHERE i.knowledge_id = knowledge_revisions.knowledge_id
        AND i.organization_id = current_org_id()
        AND can_read_workspace(i.workspace_id)
        AND (has_permission('propose', i.workspace_id)
             OR has_permission('create', i.workspace_id)
             OR has_permission('review', i.workspace_id))
    )
  );`;

const REVIEW_TASKS_INSERT = `
  CREATE POLICY p_review_tasks_insert ON review_tasks FOR INSERT WITH CHECK (
    organization_id = current_org_id()
    AND can_read_revision(revision_id)
    AND (workspace_id IS NULL OR can_read_workspace(workspace_id))
    AND (
      has_permission('review', workspace_id)
      OR EXISTS (SELECT 1 FROM knowledge_revisions r
                 WHERE r.revision_id = review_tasks.revision_id AND r.created_by_id = current_actor_id())
    )
  );`;

const REVIEWS_INSERT = `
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
        AND i.organization_id = current_org_id()
        AND (
          (reviews.decision IN ('APPROVE','REJECT','MODIFY') AND r.status = 'PENDING_REVIEW')
          OR (reviews.decision = 'QUARANTINE' AND r.status IN ('PENDING_REVIEW','APPROVED'))
          OR (reviews.decision = 'RELEASE' AND r.status = 'QUARANTINED')
        )
        AND CASE reviews.decision
              WHEN 'APPROVE' THEN
                has_permission('approve', i.workspace_id)
                AND (r.created_by_id <> current_actor_id()
                     OR self_approval_allowed(i.organization_id))
              WHEN 'REJECT' THEN
                has_permission('approve', i.workspace_id) OR has_permission('review', i.workspace_id)
              WHEN 'MODIFY' THEN
                has_permission('review', i.workspace_id)
              WHEN 'QUARANTINE' THEN
                has_permission('quarantine', i.workspace_id)
              WHEN 'RELEASE' THEN
                has_permission('release', i.workspace_id)
              ELSE false
            END
    )
  );`;

module.exports.up = (pgm) => {
  pgm.sql(`
    DROP POLICY p_revisions_insert ON knowledge_revisions;
    ${REVISIONS_INSERT}
    DROP POLICY p_review_tasks_insert ON review_tasks;
    ${REVIEW_TASKS_INSERT}
    DROP POLICY p_reviews_insert ON reviews;
    ${REVIEWS_INSERT}
  `);
};

module.exports.down = (pgm) => {
  pgm.sql(`
    DROP POLICY IF EXISTS p_reviews_insert ON reviews;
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
          AND i.organization_id = current_org_id()
          AND (
            (reviews.decision IN ('APPROVE','REJECT') AND r.status = 'PENDING_REVIEW')
            OR (reviews.decision = 'QUARANTINE' AND r.status IN ('PENDING_REVIEW','APPROVED'))
            OR (reviews.decision = 'RELEASE' AND r.status = 'QUARANTINED')
          )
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
    DROP POLICY IF EXISTS p_revisions_insert ON knowledge_revisions;
    ${REVISIONS_INSERT}
    DROP POLICY IF EXISTS p_review_tasks_insert ON review_tasks;
    ${REVIEW_TASKS_INSERT}
  `);
};
