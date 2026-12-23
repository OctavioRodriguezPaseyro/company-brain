/**
 * Phase 2/4 forward migration: verification write paths (charter item 13).
 *
 * Reason (charter §4.2):
 *   - p_runs checked can_read_target('VERIFICATION_RUN', new id), which cannot
 *     see the row being inserted, so no verification run could ever be written.
 *   - p_jobs only admitted SERVICE/SYSTEM or audit roles, but request_verification
 *     is an agent (propose-side) action (08 §4.12).
 *
 * Both policies are attributed to the verified actor.
 *
 * acceptance test: tests/integration/verification.test.ts
 */
module.exports.up = (pgm) => {
  pgm.sql(`
    CREATE POLICY p_runs_insert ON verification_runs FOR INSERT WITH CHECK (
      organization_id = current_org_id()
      AND triggered_by_type = current_actor_type()
      AND triggered_by_id = current_actor_id()
      AND can_read_revision(revision_id)
    );

    CREATE POLICY p_jobs_insert_agent ON jobs FOR INSERT WITH CHECK (
      organization_id = current_org_id()
      AND current_actor_type() = 'AGENT'
      AND kind = 'verify_revision'
      AND EXISTS (
        SELECT 1 FROM access_grants g
         WHERE g.agent_id = current_actor_id() AND g.revoked_at IS NULL
           AND (g.expires_at IS NULL OR g.expires_at > now())
      )
    );
  `);
};

module.exports.down = (pgm) => {
  pgm.sql(`
    DROP POLICY IF EXISTS p_runs_insert ON verification_runs;
    DROP POLICY IF EXISTS p_jobs_insert_agent ON jobs;
  `);
};
