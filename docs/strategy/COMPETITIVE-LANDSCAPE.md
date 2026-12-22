# Company Brain: problem and competitive landscape

Status: working notes, December 2026. Competitor facts are drawn from public
roundups (see §9) and change quickly; verify before publishing anything external.

## 1. The problem

A company's knowledge is spread across wikis, documents, tickets, chat, code and
mailboxes, and it disagrees with itself. The four hard problems are:

1. **Find** the answer across dozens of sources without moving the content.
2. **Trust** it: answers must be current, attributed and honest about conflicts.
   An assistant that sounds right is worse than one that says "I don't know".
3. **Authorize** it: a retrieved snippet must never cross the tenant, workspace
   or personal boundary of the original document.
4. **Keep it** usable by both people and agents, without a vendor storing your
   company's memory in a black box.

"Company brain" products attack this from different directions: enterprise
search, AI wikis, RAG chat front-ends, or agent memory libraries.

## 2. Market map

### Enterprise search and AI assistants (the Glean shape)

- **Glean** - one AI search across the company; 275+ connectors; quote-only
  pricing (buyer-reported median around $99K/year per Vendr, quoted around
  $45-50/user/month, seat minimum reported near 100 users). The benchmark to
  beat on connector breadth and permissions-aware search.
- **Microsoft 365 Copilot**, **Google Gemini Enterprise**, **Amazon Q Business** -
  strong when the company already lives in that suite; weak across non-native
  sources.
- **Guru** - verified answers maintained by experts; 100+ integrations; from
  roughly $25/user/month, custom pricing; strongest on support/revenue teams.
- **GoSearch**, **Dust**, **Hebbia**, **Bloomfire**, **Coworker AI** - mid-market
  and vertical variants of search, answer and agent layers.

### AI-enhanced wikis (where knowledge is authored)

- **Notion AI** ($20/seat/month Business), **Confluence + Rovo** (Confluence
  Standard around $5.42/user/month, AI credits scale with plan), **Slite**,
  **Slab**, **Tettra**, **Document360**.
- Open source: **Outline**, **BookStack**, **Wiki.js**.

These are excellent authoring surfaces but each only sees knowledge authored in
it; they become one more silo.

### Open-source RAG and retrieval stacks (the self-hosted Glean shape)

- **Onyx** (formerly Danswer) - MIT-licensed community edition, 40-50+ connectors,
  permission inheritance, chat/agents/deep research; free self-hosted or
  ~$20/user/month cloud. The closest functional open-source replacement for Glean.
- **RAGFlow** - Apache-2.0 retrieval engine with document parsing and citations
  (around 61k GitHub stars in late 2026).
- **Open WebUI**, **AnythingLLM**, **LibreChat**, **Khoj**, **Quivr**, **PrivateGPT** -
  chat-first front-ends over documents.
- **GSearchAI** - MIT, graph-RAG enterprise search with Neo4j + pgvector hybrid.

The open-source gap here is *trust governance*: these systems optimize ingestion
and answer quality, not reviewed, versioned, attributable knowledge.

### Agent memory and knowledge graphs (the "brain" for agents)

- **Zep/Graphiti** (Apache-2.0, ~30-33k stars) - bi-temporal knowledge graph on
  Neo4j/FalkorDB; knows when a fact was true and when it was learned.
- **Mem0** (Apache-2.0, ~63k stars) - extraction-based fact memory with vector store.
- **Letta** (Apache-2.0, ~24k stars) - stateful agent runtime with memory tiers.
- **Cognee** (Apache-2.0, ~33k stars) - document-to-graph memory pipelines.
- **Supermemory**, **LangMem** and MCP memory servers - lighter vector-first options.

These are per-agent or per-user memories. None is a company-wide, ACL-governed,
human-reviewed knowledge base.

### Building blocks

PostgreSQL + pgvector, Neo4j, Qdrant, Weaviate, Milvus, Elasticsearch, Redis.
Almost every product above needs several of these.

## 3. What the leaders do well

| Strength | Who leads | Consequence for us |
|---|---|---|
| Connector breadth and permissions sync | Glean, Onyx | We cannot compete here until ingestion (Phase 2) |
| Authoring UX | Notion, Confluence | We are not a wiki editor; we integrate instead |
| Answer quality / chat | Glean, Onyx, RAGFlow | Requires models; our MVP must work with none |
| Temporal memory | Zep/Graphiti | We already model bitemporal validity and recorded-at |
| Time-to-demo | Notion, Guru | Our advantage must be "one Postgres, `docker compose up`" |

## 4. The gap we target

Most alternatives pick one layer: ingest+chat (Onyx, RAGFlow), authoring (Notion,
Confluence), or agent memory (Zep, Mem0). What is missing in open source is the
**trust substrate between them**:

1. **Human-reviewed knowledge.** Proposals are never auto-approved; approval is
   bound to the exact revision hash (CH-CANON-v1), with separation of duties.
2. **Provenance and evidence.** Every claim carries source evidence, and the
   audit log is append-only and hash-chained.
3. **Bitemporal truth.** "What did we believe in March" and "what was true in
   March" are different questions and both are answerable.
4. **Conflicts are first-class.** Contradictions are recorded, never silently merged;
   entity resolution is deterministic and ambiguity is explicit.
5. **ACL-first.** Postgres RLS enforces organization, workspace and personal scope;
   permissions live with the data, not around a chat UI.
6. **Agent-ready, model-free.** The core works with no AI provider; agents (MCP,
   Phase 4) get the same governed knowledge as people.
7. **Fast to run.** One PostgreSQL database is the only runtime dependency: no
   vector DB, graph DB, Redis or search cluster. Self-hosted, one org per
   deployment, AGPL-3.0.

## 5. Positioning statement

> Company Brain is the open-source, self-hosted trust layer for company
> knowledge: reviewed, versioned, permission-aware facts that people and agents
> can query - on a single PostgreSQL, with no AI vendor in the loop.

## 6. Honest gaps against the competition

| Gap | Phase (design) |
|---|---|
| Ingestion connectors and document parsing | Phase 2 |
| Chat/UI surface | Phase 10 (UX) |
| Embeddings / semantic and multilingual search | Phase 7 |
| MCP server and agent credentials | Phase 4 |
| Slack/email/business API actions | Phase 6 |
| KMS-backed erasure, PITR backups | Phase 5/8 |

Until those exist, the closest comparison is "the governance core of Onyx/Guru",
not a full Glean replacement.

## 7. Why "fast" is a design property, not a benchmark trick

- One database to run, back up and secure; no cross-store consistency.
- Retrieval is SQL: ACL filters, bitemporal predicates and full-text ranking in
  one query, so security is never bolted on after ranking.
- No model call on the read path: p50 latency is database latency.
- Measured baseline and optimizations: see `docs/performance/PERF.md`.

## 8. Sources

- Quely, "Glean Alternatives and Competitors" (2026) - glean alternatives blog
- frntir.ai, "Glean Alternatives: AI Knowledge & Search Tools" (2026)
- Pickaxe, "13 Best AI Knowledge Base Tools" (2026)
- Coworker AI, "24 Best Guru Alternatives" (2026), Vendr pricing data
- Onyx, "Open-Source Glean Alternatives for Enterprise Search" (2026)
- DeployOpen, "Open-source alternatives to Glean"
- ProvenLabs, "RAGFlow: Free Glean Alternative for Enterprise Search"
- dreaming.press, "Open-source agent memory libraries: Mem0, Zep, Letta, Cognee"
- xerj.org, "Best Mem0 alternatives 2026"
