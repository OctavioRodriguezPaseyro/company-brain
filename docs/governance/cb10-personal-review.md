# CB-10 - Personal content review and retrieval

**Date:** 2026-12-23
**Status:** Decided and implemented (migrations 018, `src/services/reviews.ts`, `src/services/knowledge.ts`)
**Related:** `OQ-005`, design `04 §11` and `§13`, design `05 §3` and `§8.2`, design `07 §2`

## The gap

A `PERSONAL` workspace is readable only by its owner (`can_read_workspace`,
`p_items`), and approval requires a human reviewer (`reviews.ts`). The owner was
therefore the only possible reviewer, but self-approval was denied
unconditionally. Personal proposals stayed `PENDING_REVIEW` forever and, because
`current_revision_id` is only set on approval, their content could not be read
through the API either.

A second limitation compounded it: personal content is sealed at write, so the
generated `doc_tsv` indexes the title and the `[encrypted]` tombstone, never the
body. Even an approved note could not be found by its content.

## Decision

1. **Owner self-approval is allowed only in the owner's personal workspace.**
   This is a narrow exception to `OQ-005`; shared workspaces keep the default
   separation of duties. `self_approval_allowed_for_workspace(org, ws)` is the
   single predicate used by both `approve()` and the `p_reviews_insert` policy.
   The exception is visible in the data (`reviews.reviewer_id` equals the
   revision author) and in the approval audit event. Any future sharing of
   personal content into a shared workspace still requires a non-owner reviewer
   (`SHARING_PROPOSED -> APPROVED_SHARED`).
2. **Personal search decrypts for the owner.** The search path keeps the
   lexical query for ordinary content and, for the owner's readable personal
   revisions, opens the sealed fields in memory and matches the query against
   the plaintext. RLS still limits the candidate rows to the owner; ciphertext
   columns are discarded before the result is returned.
   Cost is linear in the owner's personal revisions (only the current revision
   of each item), which is acceptable at personal-workspace scale.

## Consequences

- Personal notes can be approved by their owner, read through the API and found
  by their body text; nobody else can read them.
- `OQ-005` remains the default for shared content. The design documents are
  frozen, so this record is the authoritative note for the exception.
- Personal search is in-memory on the server: it does not use the GIN index for
  sealed bodies and it decrypts only the caller's own rows.
