/**
 * Phase 1 forward migration: security review decisions (charter item 10).
 *
 * Reason (charter §4.2): the review-binding INSERT policy from migration 002
 * only accepted reviews for revisions in PENDING_REVIEW. A RELEASE review is
 * necessarily written while the revision is QUARANTINED, and a QUARANTINE
 * review may target an already approved revision, so those decisions could
 * never be recorded. The binding rules are unchanged; only the state each
 * decision may apply to is made explicit.
 *
 * acceptance test: tests/integration/security_reviews.test.ts
 */

module.exports.up = (pgm) => {
  pgm.sql(`
    DROP POLICY p_reviews_insert ON reviews;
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
          AND r.status = 'PENDING_REVIEW'
          AND i.organization_id = current_org_id()
          AND CASE reviews.decision
                WHEN 'APPROVE' THEN
                  has_permission('approve', i.workspace_id)
                  AND (r.created_by_id <> current_actor_id()
                       OR self_approval_allowed(i.organization_id))
                WHEN 'REJECT' THEN
                  has_permission('approve', i.workspace_id) OR has_permission('review', i.workspace_id)
                ELSE false
              END
      )
    );
  `);
};
