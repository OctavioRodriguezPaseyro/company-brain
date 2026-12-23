# CB-09 - SECURITY DEFINER functions need an RLS-exempt owner

**Date:** 2026-12-23
**Status:** Verified and documented; operational check added
**Related:** design `03 §1` and `§2`, `src/auth.ts`, `migrations/1700000000001_api_tokens.cjs`, `migrations/1700000000002_runtime_write_paths.cjs`, `tests/integration/security_definer.test.ts`

## The gap

`authenticate_token()` and `write_audit_event()` are `SECURITY DEFINER` and run
before (or outside) a tenant transaction context. `api_tokens` and
`audit_events` have `FORCE ROW LEVEL SECURITY`, and their policies require the
context those functions do not have. A function owner that is a normal role is
therefore subject to RLS: the lookup returns no rows and login fails, or the
audit insert is rejected.

Development hides it because migrations run as the `postgres` superuser, which
is exempt from RLS.

## Reproduction

`tests/integration/security_definer.test.ts` creates a throwaway role and a
copy of the token lookup, owned by that role, then calls it as `app_login`
without tenant context:

- owner without `BYPASSRLS` -> zero rows, although the token exists;
- after `ALTER ROLE ... BYPASSRLS` -> the token row is returned.

## Requirement

The owner of the auth/audit definer functions must be exempt from RLS:

- be a superuser, or
- have `BYPASSRLS` (for example a dedicated definer role that owns only these
  functions), or
- be covered by an explicit policy design that does not depend on a
  client-settable marker (a redesign, not a configuration change).

`scripts/provision-runtime.ts` now warns at provisioning time when the owner of
either function is neither superuser nor `BYPASSRLS`, instead of failing later
at login. `app_runtime` itself still must not own tables and must not have
`BYPASSRLS` (design `03 §1`).
