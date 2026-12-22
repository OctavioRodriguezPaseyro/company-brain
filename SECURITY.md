# Security policy

Company Brain stores and retrieves company knowledge, so security reports are welcome and treated seriously.

## Reporting a vulnerability

Please **do not** open a public issue. Use GitHub's private vulnerability reporting
(Security tab → "Report a vulnerability") on this repository. If that is not available,
contact the maintainers privately through the platform where the project is hosted.

Include:

- affected commit or version,
- a reproduction (request, payload, environment),
- the impact you observed,
- logs with secrets and personal data removed.

## What to expect

This project is maintained on a best-effort basis. Reports are acknowledged when the
maintainers can act on them, and fixes are noted in the changelog with credit unless
you prefer to stay anonymous.

## Scope notes

Useful reports include authorization bypasses (tenant, workspace or personal scope;
review separation of duties), token handling flaws, audit-chain tampering and
idempotency bugs. The threat model is documented in `docs/design/05-SECURITY-AND-PRIVACY.md`.

Known accepted boundary: the database trusts the identity asserted by the application
runtime after token verification (`P0-011`, design document `05 §3.6`). A compromised
application runtime is out of scope for the RLS layer itself.

Do not test against production data. The repository ships a disposable local database
(`scripts/prepare-test-db.sh`).
