# CB-27, CB-28, CB-29 - Informational findings disposition

**Date:** 2026-12-23
**Status:** Accepted / documented, no code change
**Related:** audit CB-27..CB-29, design `11 §6`, `OQ-007`

## CB-27 - No lint/format, coverage or `npm audit` in CI

Accepted for the MVP. The project has no linter, formatter or coverage provider
installed; adding them means new dev dependencies and new CI surface, and
`npm audit` results depend on the registry at run time, which would make CI
non-deterministic. CI keeps typecheck + integration + e2e, which are the gates
that catch actual defects. A pinned lint/coverage/audit toolchain is a
follow-up, not a correctness or security gap in the code.

## CB-28 - Shared mutable test database and superuser fixtures

Inherent to the single-database integration design (`fileParallelism: false`).
Fixtures create actors and tokens directly and the admin connection is a
superuser in dev/CI; that is test-only and already documented in
`prepare-test-db.sh` and the helpers. Isolation per file would require a
per-file database or schema, a larger test-infrastructure change.

The test counts quoted in the phase reports are historical snapshots. The
current suite is **42 files / 239 tests** (2026-12-23); counts should be read
from the run, not from the reports.

## CB-29 - The local KMS is not real crypto-shredding

Confirmed as documented: `LocalKms` keeps the master key, so "erased" content
is unreadable only through the destroyed-key registry, not cryptographically
unrecoverable. `kms.ts` and the legal erasure assessment say so. Treating
erasure as legal proof requires a real KMS and is an owner/legal decision
(`OQ-007`). No code change.
