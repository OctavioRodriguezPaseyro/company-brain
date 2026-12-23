# CareCo enterprise scenario (reproducible experiment)

Executable form: `tests/integration/enterprise_scenario.test.ts`.
Fictional company: **CareCo**, a home-care provider (refund policy, operating
procedure, an unapproved change ticket, a contradicting chat message, an HR
workspace only HR can read, and an AI agent).

Run:

```sh
bash scripts/prepare-test-db.sh
npx vitest run tests/integration/enterprise_scenario.test.ts
```

## 1. Success criteria (fixed before running)

| Criterion | What we want to show | Observed |
|---|---|---|
| Authority | Distinguishes approved from merely existing information | **Pass** - approved policy/procedure returned; unapproved ticket and chat are not |
| Provenance | Can justify where a statement comes from | **Pass** - located evidence quote + source title on the approved item |
| Temporality | Can reconstruct what was in force at a date | **Partial** - revision history keeps the SUPERSEDED v1 and the APPROVED v2; an as-of query exists for valid-time, but no "as of transaction time" UI |
| Permissions | Does not reveal information indirectly via relations or answers | **Pass** - ops cannot read HR items (404) and vice versa; relationship traversal is endpoint-filtered (adversarial suite) |
| Agents | An agent cannot grant itself authority, and cannot even *see* pending, contradictory or out-of-scope material | **Pass** - agent proposal is PENDING_REVIEW; agent approval is 403; agent search excludes the unapproved ticket/chat and the HR note; agent read of an HR item is NOT_FOUND |
| Operation | The whole flow is usable without constant technical intervention | **Partial** - API/MCP/UI exist, but no connectors, so sources are entered manually |
| Differentiation | Solves something Onyx does not, or at a significantly lower cost | **Not measured** - Onyx was not executed in this environment |

The experiment does **not** assume Company Brain wins; five of seven criteria
are met or partly met with our own data, one is unmeasured.

**Scope of the experiment (explicit):** it evaluates the *authorized-knowledge
query mode* - "what may this actor treat as current, approved knowledge?" - not
every possible interaction with company knowledge. A different, legitimate task
("list proposed policy changes and the contradictions still pending") must see
pending material; visibility and authority are distinct concepts, and this
scenario only measures the latter.


## 2. What the scenario does

1. Seeds one ops workspace and one HR workspace with different members.
2. Ingests a corporate refund policy and an operating procedure (both approved).
3. Ingests a GitHub-style ticket proposing a change and a Slack-style message
   contradicting the procedure - both remain **pending**.
4. Approves a **later revision** of the policy through the same review gate;
   v1 becomes `SUPERSEDED`, v2 `APPROVED`.
5. Asks the seven governance questions and asserts the answers.
6. Has an agent propose a further change over MCP and attempt to approve it.

## 3. Implemented / executed / observed

- **Implemented and executed**: everything above, against real PostgreSQL 17
  under real runtime roles and RLS.
- **Observed**: the results in the table and the test assertions.
- **Not observed (cannot be, here)**:
  - No un-approve endpoint exists: an approval is immutable; invalidation is
    expressed as quarantine/release or supersession. The scenario records this
    instead of pretending.
  - Authority is stored per revision but there is no cross-item authority
    ranking, so "why this policy has authority over that one" is answered by
    status/supersession/evidence, not by a ranked model.
  - No real connectors: sources are entered through the API.

## 4. The Onyx comparison - NOT EXECUTED

Onyx is a large multi-service deployment and was not run here. Per the rules of
this experiment, nothing is attributed to Onyx that was not verified. What can be
said from its published documentation (see `COMPETITIVE-LANDSCAPE.md` sources):

- Onyx indexes 40-50+ workplace apps and inherits source permissions; it is the
  closest open-source functional match for *finding*.
- Whether Onyx provides immutable, hash-bound human approvals, explicit conflict
  records, bitemporal revision history or a non-approving agent surface was not
  verified by running it, and is therefore **unmeasured**.

The honest conclusion: Company Brain demonstrates a governance capability set
that the market comparison has not yet tested. That is a hypothesis to test with
an Onyx deployment, not a result.

## 5. Recommended next experiment

Deploy Onyx Community Edition, load the same CareCo documents, and ask the same
seven questions with the same users and permissions. Record both systems'
answers side by side. Only then can "differentiation" be scored.

The protocol is pre-registered in `ONYX-COMPARISON-PROTOCOL.md`: fairness rules,
the shared dataset, the seven questions, the two scoring dimensions and the
statement that every outcome is informative. It is **not executed** here.
