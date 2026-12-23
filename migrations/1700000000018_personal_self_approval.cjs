/**
 * CB-10: personal content could never be approved. A PERSONAL workspace is
 * readable only by its owner, and approve requires a human, so the owner is
 * the only possible reviewer -- yet self-approval was denied unconditionally.
 * The item stayed PENDING_REVIEW forever and, without current_revision_id,
 * was not readable through the API either.
 *
 * This is a narrow, audited exception to OQ-005: the owner of the personal
 * workspace may approve content they submitted there. Shared workspaces keep
 * the default separation of duties (and any future sharing still requires a
 * non-owner reviewer). Recorded in docs/governance/cb10-personal-review.md.
 *
 * acceptance test: tests/integration/personal_content.test.ts
 */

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
                     OR self_approval_allowed_for_workspace(i.organization_id, i.workspace_id))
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

const REVIEWS_INSERT_BEFORE = `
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
    CREATE OR REPLACE FUNCTION self_approval_allowed_for_workspace(p_org uuid, p_ws uuid)
    RETURNS boolean AS $$
      SELECT self_approval_allowed(p_org)
          OR (p_ws IS NOT NULL
              AND is_personal_workspace(p_ws)
              AND EXISTS (SELECT 1 FROM workspaces w
                          WHERE w.workspace_id = p_ws
                            AND w.organization_id = p_org
                            AND w.owner_user_id = current_actor_id()));
    $$ LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public;

    DROP POLICY p_reviews_insert ON reviews;
    ${REVIEWS_INSERT}
  `);
};

module.exports.down = (pgm) => {
  pgm.sql(`
    DROP POLICY p_reviews_insert ON reviews;
    ${REVIEWS_INSERT_BEFORE}
    DROP FUNCTION IF EXISTS self_approval_allowed_for_workspace(uuid, uuid);
  `);
};
