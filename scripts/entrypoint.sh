#!/bin/sh
# Container entrypoint: migrate, provision, bootstrap, then serve.
set -eu
: "${MIGRATION_DATABASE_URL:?MIGRATION_DATABASE_URL is required}"
: "${DATABASE_URL:?DATABASE_URL is required}"

echo 'applying migrations...'
npx tsx scripts/migrate.ts up

echo 'provisioning runtime role...'
npx tsx scripts/provision-runtime.ts

echo 'bootstrapping organization and owner credential...'
# The owner token is written to a file instead of the container log; bootstrap
# is idempotent, so restarts do not mint (or print) another one (CB-20).
BOOTSTRAP_TOKEN_FILE=${BOOTSTRAP_TOKEN_FILE:-/tmp/company-brain-owner-token} npx tsx scripts/bootstrap.ts

echo 'starting API...'
exec npx tsx src/server.ts
