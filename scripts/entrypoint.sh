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
npx tsx scripts/bootstrap.ts

echo 'starting API...'
exec npx tsx src/server.ts
