/**
 * CB-08 (remaining part): the broad ALL policies let any reader UPDATE or
 * DELETE every row it can see. This migration narrows the highest-value holes
 * without changing any application write path:
 *
 * 1. DELETE is denied at runtime on every RLS table by a RESTRICTIVE policy
 *    (restrictive policies are ANDed with the permissive ones). The application
 *    never deletes tenant rows -- immutability and erasure are status/key based
 *    -- so the only DELETE callers are superuser maintenance and tests.
 * 2. users/organization_members/workspace_members are split by command:
 *    SELECT keeps its current scope; UPDATE is limited to the actor's own user
 *    row (key provisioning) or an actor with the erase permission (erasure
 *    revokes memberships and tombstones the subject); INSERT/DELETE are denied
 *    to the runtime role (bootstrap and fixtures run as the migration role).
 *
 * acceptance test: tests/integration/ac07_rls.test.ts
 */

const TENANT_TABLES = `
  SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relrowsecurity
     AND c.relname <> 'company_brain_migrations'`;

module.exports.up = (pgm) => {
  pgm.sql(`
    DO $$
    DECLARE t record;
    BEGIN
      FOR t IN ${TENANT_TABLES}
      LOOP
        EXECUTE format('CREATE POLICY %I ON %I AS RESTRICTIVE FOR DELETE USING (false)',
                       'deny_delete_' || t.relname, t.relname);
      END LOOP;
    END $$;

    DROP POLICY p_users ON users;
    CREATE POLICY p_users_select ON users FOR SELECT USING (organization_id = current_org_id());
    CREATE POLICY p_users_update ON users FOR UPDATE
      USING (organization_id = current_org_id()
             AND (user_id = current_actor_id() OR has_permission('erase')))
      WITH CHECK (organization_id = current_org_id()
             AND (user_id = current_actor_id() OR has_permission('erase')));

    DROP POLICY p_org_members ON organization_members;
    CREATE POLICY p_org_members_select ON organization_members FOR SELECT
      USING (organization_id = current_org_id());
    CREATE POLICY p_org_members_update ON organization_members FOR UPDATE
      USING (organization_id = current_org_id() AND has_permission('erase'))
      WITH CHECK (organization_id = current_org_id() AND has_permission('erase'));

    DROP POLICY p_ws_members ON workspace_members;
    CREATE POLICY p_ws_members_select ON workspace_members FOR SELECT
      USING (organization_id = current_org_id() AND can_read_workspace(workspace_id));
    CREATE POLICY p_ws_members_update ON workspace_members FOR UPDATE
      USING (organization_id = current_org_id() AND has_permission('erase'))
      WITH CHECK (organization_id = current_org_id() AND has_permission('erase'));
  `);
};

module.exports.down = (pgm) => {
  pgm.sql(`
    DROP POLICY p_users_select ON users;
    DROP POLICY p_users_update ON users;
    CREATE POLICY p_users ON users USING (organization_id = current_org_id());

    DROP POLICY p_org_members_select ON organization_members;
    DROP POLICY p_org_members_update ON organization_members;
    CREATE POLICY p_org_members ON organization_members USING (organization_id = current_org_id());

    DROP POLICY p_ws_members_select ON workspace_members;
    DROP POLICY p_ws_members_update ON workspace_members;
    CREATE POLICY p_ws_members ON workspace_members USING (
      organization_id = current_org_id() AND can_read_workspace(workspace_id));

    DO $$
    DECLARE t record;
    BEGIN
      FOR t IN SELECT c.relname, p.polname
                 FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid
                WHERE p.polname LIKE 'deny_delete_%'
      LOOP
        EXECUTE format('DROP POLICY %I ON %I', t.polname, t.relname);
      END LOOP;
    END $$;
  `);
};
