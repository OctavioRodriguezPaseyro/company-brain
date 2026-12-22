# Phase 10 implementation charter (reviewer MVP)

**Authorization:** Granted by the project owner on 2026-12-22 ("continue without interruptions").
**Baseline:** Phase 2 working tree; plans in `docs/governance/roadmap/phase-08-10-plan.md`.
**Scope of this increment:** the reviewer-critical screens only, server-rendered.

## 1. Scope (included)

1. Human login with an API token over an httpOnly, SameSite=Strict session cookie.
2. Dashboard, knowledge search and knowledge detail (content, hash, evidence, revisions).
3. Review queue and review bundle with approve/reject actions (the same service
   layer as the API; no approval from anywhere else).
4. Status badges with the design's precedence, private-scope marking, and safe
   rendering of untrusted content (HTML-escaped by construction).
5. CSRF protection (double-submit cookie) for every state-changing form.
6. Integration tests over the rendered HTML.

## 2. Explicit exclusions

Admin/permission/agent/cost/audit screens, quarantine/release/modify UI, notifications,
rich editor, JavaScript framework, mobile layout, i18n. They follow in later increments.

## 3. Acceptance criteria

- AC-10.1 A reviewer can log in and see the review queue.
- AC-10.2 The review bundle shows the exact content hash and content being decided (`UX-011`).
- AC-10.3 Approve/reject through the UI produces the same result as the API, including
  `STALE_REVISION` on a stale expected revision.
- AC-10.4 Stale, rejected, superseded and private states are visibly distinguishable (`UX-018`).
- AC-10.5 Knowledge content containing HTML/script is rendered as inert text (no XSS).
- AC-10.6 A form without a valid CSRF token is rejected.
- AC-10.7 Unauthenticated requests are redirected to the login page.

## 4. Change-control rules

Same as Phase 1: forward migrations only, no baseline edits, every commit mapped to
a charter item, tests against real PostgreSQL.

## 5. Completion

The reviewer MVP is complete when AC-10.1..AC-10.7 pass and the owner receives the
increment report.
