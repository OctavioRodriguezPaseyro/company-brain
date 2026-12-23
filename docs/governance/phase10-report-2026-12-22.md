# Phase 10 increment report - 2026-12-22 (reviewer MVP)

**Charter:** `phase10-implementation.md`.
**Status: MVP COMPLETE** for the charter's scope (AC-10.1..AC-10.7). The full
16-screen product remains future work.

## 1. Acceptance criteria

`npx vitest run`: 27 files, 141 tests, all passing against real PostgreSQL 17.

| AC | Criterion | Passed | Test |
|---|---|---|---|
| AC-10.1 | Log in and see the review queue | yes | `ui.test.ts` |
| AC-10.2 | Review bundle shows exact hash and content | yes | `ui.test.ts` |
| AC-10.3 | Approve/reject match the API, incl. `STALE_REVISION` | yes | `ui.test.ts` |
| AC-10.4 | Stale/rejected/superseded/private distinguishable | yes (badges + PRIVATE marker) | `ui.test.ts` |
| AC-10.5 | Content rendered as inert text (no XSS) | yes | `ui.test.ts` |
| AC-10.6 | Missing CSRF token rejected | yes | `ui.test.ts` |
| AC-10.7 | Unauthenticated requests redirect to login | yes | `ui.test.ts` |

## 2. What landed

- `src/web/html.ts`: escaping template (`html`), `SafeHtml`, status badges with the
  design's precedence classes, minimal layout.
- `src/web/routes.ts`: token login over httpOnly `SameSite=Strict` cookies,
  double-submit CSRF, dashboard, search, knowledge detail (with PRIVATE marker),
  review queue, review bundle, approve/reject forms. Every action goes through
  the same service layer as the API.
- Server-rendered HTML only: no JavaScript framework, no build step.

## 3. Defects found and fixed

| ID | Defect | Fix |
|---|---|---|
| `P10-001` | `/ui` routes were behind the API bearer-token hook, so login was unreachable | The hook skips `/ui`; the UI authenticates by session cookie |
| `P10-002` | The UI sent responses inside the transaction, so a client could see success before commit (or after a failed commit) | Handlers return a rendered response; it is sent only after `withActor` commits |

## 4. Follow-up increment (2026-12-23)

Added the audit history screen (with hash-chain verification over the visible
slice), the maintenance/health screen (job states, expired leases, source
count), the agents screen (credential issuance shown once, revocation), the
usage/cost screen and the permission matrix. Job, usage and permission details
are restricted to administrator roles. `admin_ui.test.ts` covers each screen,
including the non-administrator view.

## 5. Accessibility and browser tests (2026-12-23)

`tests/e2e/a11y.spec.ts` runs Playwright against the real fastify app in
Chromium and scans the login, overview, search, review queue, review bundle and
knowledge detail pages with axe-core under the WCAG 2.1 A/AA rule set. All six
pass with zero violations. Run with `npm run test:e2e` (CI installs Chromium).

## 6. Remaining for the full product

Notifications, richer editor, i18n, deeper admin workflows.
