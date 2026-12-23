#!/usr/bin/env bash
# Disposable Phase 1 integration database. Not production.
# Requires Docker: a PostgreSQL container named $CB_TEST_CONTAINER (default
# cb-phase1) publishing $CB_TEST_PORT (default 55433).
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CONTAINER="${CB_TEST_CONTAINER:-cb-phase1}"
PORT="${CB_TEST_PORT:-55433}"
DB=company_brain_test
ORG=11111111-2222-4222-8222-333333333333
OTHER_ORG=22222222-3333-4333-8333-444444444444
ADMIN_URL="postgres://postgres:phase0@127.0.0.1:${PORT}/${DB}"

docker exec "$CONTAINER" dropdb -U postgres --if-exists "$DB" >/dev/null
docker exec "$CONTAINER" createdb -U postgres "$DB"

q() { docker exec "$CONTAINER" psql -U postgres -d "$DB" -v ON_ERROR_STOP=1 -Atq -c "$1"; }

export MIGRATION_DATABASE_URL="$ADMIN_URL"
export DATABASE_URL="$ADMIN_URL"
(cd "$ROOT" && npm run migrate:up >/dev/null)

# Least-privilege runtime role and grants for this disposable database.
# Production role provisioning is infrastructure work (docs/design/03 §1).
if [[ "$(q "SELECT 1 FROM pg_roles WHERE rolname='app_runtime'")" != "1" ]]; then
  q "CREATE ROLE app_runtime NOLOGIN;"
fi
q "GRANT USAGE ON SCHEMA public TO app_runtime;
   GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO app_runtime;
   GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO app_runtime;
   GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO app_runtime;"

export COMPANY_BRAIN_ORG_ID="$ORG"
OWNER_TOKEN=$(cd "$ROOT" && BOOTSTRAP_PRINT_TOKEN=1 npm run bootstrap 2>/dev/null | awk -F= '/^TOKEN=/{print $2}')

GLOBAL_WS="aaaaaaaa-1111-4111-8111-111111111111"
PROJECT_WS="aaaaaaaa-2222-4222-8222-222222222222"
q "INSERT INTO workspaces(workspace_id,organization_id,kind,slug,name,visibility)
    VALUES ('$GLOBAL_WS','$ORG','GLOBAL','global','Global','ORGANIZATION'),
           ('$PROJECT_WS','$ORG','PROJECT','alpha','Alpha','WORKSPACE');"

make_token() {
  local org="$1" email="$2" role="$3" token
  token="cbk_$(head -c 32 /dev/urandom | base64 | tr -d '/+=\n' | cut -c1-43)"
  q "INSERT INTO users(organization_id,email,display_name)
      VALUES ('$org','$email','$email') ON CONFLICT (organization_id, lower(email)) DO NOTHING;"
  local uid
  uid=$(q "SELECT user_id FROM users WHERE organization_id='$org' AND email='$email';")
  q "INSERT INTO organization_members(organization_id,user_id,role)
      VALUES ('$org','$uid','$role') ON CONFLICT (organization_id,user_id) DO UPDATE SET role='$role',revoked_at=NULL;"
  q "INSERT INTO api_tokens(organization_id,actor_type,actor_id,token_prefix,token_hash,scopes,expires_at)
      VALUES ('$org','USER','$uid','${token:0:12}',encode(digest('$token','sha256'),'hex'),'[\"*\"]'::jsonb,now()+interval '30 days');"
  printf '%s' "$token"
}
REVIEWER_TOKEN=$(make_token "$ORG" "reviewer@company.test" REVIEWER)
MEMBER_TOKEN=$(make_token "$ORG" "member@company.test" MEMBER)
# Second organization exists only to prove RLS isolation (defense-in-depth, not multi-tenant support).
q "INSERT INTO organizations(organization_id,slug,name)
    VALUES ('$OTHER_ORG','otherco','Other Co') ON CONFLICT (organization_id) DO NOTHING;"
OTHER_TOKEN=$(make_token "$OTHER_ORG" "other@otherco.test" OWNER)

# Workspace-scoped roles: the project workspace is not organization-visible.
REVIEWER_UID=$(q "SELECT user_id FROM users WHERE organization_id='$ORG' AND email='reviewer@company.test';")
MEMBER_UID=$(q "SELECT user_id FROM users WHERE organization_id='$ORG' AND email='member@company.test';")
OWNER_UID=$(q "SELECT user_id FROM users WHERE organization_id='$ORG' AND email='owner@company.test';")
q "INSERT INTO workspace_members(organization_id,workspace_id,user_id,role)
    VALUES ('$ORG','$PROJECT_WS','$REVIEWER_UID','REVIEWER'),
           ('$ORG','$PROJECT_WS','$MEMBER_UID','CONTRIBUTOR'),
           ('$ORG','$PROJECT_WS','$OWNER_UID','WORKSPACE_ADMIN')
    ON CONFLICT (workspace_id,user_id) DO UPDATE SET role=EXCLUDED.role, revoked_at=NULL;"

# Personal workspace owned by the member, for personal-scope isolation tests.
PERSONAL_WS="aaaaaaaa-3333-4333-8333-333333333333"
q "INSERT INTO workspaces(workspace_id,organization_id,kind,slug,name,visibility,owner_user_id)
    VALUES ('$PERSONAL_WS','$ORG','PERSONAL','member-personal','Member Personal','PRIVATE','$MEMBER_UID')
    ON CONFLICT (workspace_id) DO NOTHING;"
# A personal workspace grants its owner full permissions (04 §11).
q "INSERT INTO workspace_members(organization_id,workspace_id,user_id,role)
    VALUES ('$ORG','$PERSONAL_WS','$MEMBER_UID','WORKSPACE_ADMIN')
    ON CONFLICT (workspace_id,user_id) DO UPDATE SET role=EXCLUDED.role, revoked_at=NULL;"

cat > "$ROOT/tests/.env.test" <<EOF
# Test-only. The API itself runs as app_login (DATABASE_URL) and never sees ADMIN_DATABASE_URL.
DATABASE_URL=postgres://app_login:phase0@127.0.0.1:${PORT}/${DB}
ADMIN_DATABASE_URL=${ADMIN_URL}
ORG_ID=${ORG}
OTHER_ORG=${OTHER_ORG}
GLOBAL_WS=${GLOBAL_WS}
PROJECT_WS=${PROJECT_WS}
PERSONAL_WS=${PERSONAL_WS}
OWNER_TOKEN=${OWNER_TOKEN}
REVIEWER_TOKEN=${REVIEWER_TOKEN}
MEMBER_TOKEN=${MEMBER_TOKEN}
OTHER_TOKEN=${OTHER_TOKEN}
EOF
echo "test database ready: $DB"
