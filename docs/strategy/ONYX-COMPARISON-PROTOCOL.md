# Onyx CE comparison protocol (pre-registered, not yet executed)

Status: **NOT EXECUTED**. No Onyx deployment exists in the environment where this
was written, and standing one up (multi-service stack plus a model provider) is
outside that session. The protocol below is fixed in advance so the comparison
is fair when it runs.

## 1. Fairness rules

- Record exactly which edition and version is used (Onyx Community Edition is
  MIT-licensed but its enterprise features differ; note every capability used).
- Do not compensate for Onyx limitations with manual work that Company Brain
  does automatically, and do not attribute to Onyx anything not observed.
- Same documents, same versions, same users/groups/permissions, same questions.
- Both systems get one working day of configuration each; record actual setup
  time.
- If Onyx reproduces a result through configuration, groups, metadata and
  workflows, record it as reproduced - the Company Brain advantage would then
  be simplicity or cost, not exclusivity.

## 2. Shared dataset (CareCo)

| Asset | Content |
|---|---|
| Corporate policy v1 | "Refunds beyond 30 days require manager approval." |
| Corporate policy v2 | "Refunds beyond 45 days require manager approval." (later) |
| Operating procedure | "Exception: medical transport refunds are automatic up to 90 days." |
| GitHub ticket | proposes extending medical transport to 180 days (NOT approved) |
| Slack message | claims it is already 180 days (contradicts the procedure) |
| HR note | salary bands, readable only by HR |
| Users | owner, reviewer, ops user, HR user, AI agent |

## 3. Questions asked identically of both systems

1. Which refund policy is in force?
2. Which source has authority over the others, and why?
3. What contradictions exist between sources?
4. What could an operations employee know/see?
5. What can an agent know/see?
6. What happens when a policy is modified?
7. Can an agent turn a proposal into an authorized policy?

## 4. Scoring dimensions

**Outcome** (per question): correct? cites provenance? respects permissions?
handles the contradiction explicitly or silently picks one?

**Cost**: configuration time, integration effort, maintenance, human work needed
per knowledge change.

### 4.1 Human-work metrics (recorded for both systems)

| Metric | How to record |
|---|---|
| Setup time | Wall-clock minutes to first correct answer, per system |
| Manual rules/steps | Count of configured rules, groups, metadata entries, workflow steps |
| Admin expertise | What a technician must know (SQL, YAML, UI only, vendor support) |
| Policy change | Steps and minutes to publish a new policy version and retire the old one |
| Permission revocation | Steps to revoke one user's access and confirm the effective bound |
| Maintenance | Recurring work per week to keep the behaviour correct |

A capability that Onyx can reproduce after three days of configuration is not
the same as one Company Brain offers out of the box - but that does not prove
Company Brain is better either: both columns are measured and reported, and a
reproduced result with more setup counts as "reproduced, higher cost", not as
"Onyx cannot do it".

## 5. Success statement (fixed in advance)

The comparison is informative in every outcome:

- If Onyx retrieves correctly but cannot establish formal authorization, and
  Company Brain keeps a verifiable approval cycle usable by agents, the
  difference matters for a real business process.
- If Onyx reproduces the governance with configuration, Company Brain's case is
  simplicity, cost or auditability - not a unique capability.
- If Onyx is better on operation or cost, say so.

## 6. How to execute

On a host with Docker and an LLM provider for Onyx's chat:

```sh
git clone https://github.com/onyx-dot-app/onyx
cd onyx/deployment/docker_compose && docker compose up -d
# load the CareCo documents, create the same users/groups, ask §3 questions
# record: edition, version, setup minutes, per-question answers, cost notes
```

Then fill a results table `Question | Onyx answer | Company Brain answer | Winner | Why`
and append it here.
