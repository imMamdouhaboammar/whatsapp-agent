# OpenViking-Inspired Architecture Spec for `whatsapp-agent`

## Design Goals

Deliver a **luxurious, fast, and contextually sharp** WhatsApp AI experience without adding any new UI pages—upgrading the backend memory engine, AI harness, `ModeratorAgent` turn pipeline, `ToolRegistry`, and MCP server.

## Module 1: `src/domain/context-tier-engine.ts`

- **Virtual URI Scheme (`ctx://`)**:
  - `ctx://contacts/<chatId>/dossier`
  - `ctx://contacts/<chatId>/memories/<category>/<id>`
  - `ctx://contacts/<chatId>/folds/<foldId>`
  - `ctx://brands/<brandId>/experiences/<id>`
  - `ctx://brands/<brandId>/skills/<id>`
- **Tiered Materialization (`L0` / `L1` / `L2`)**:
  - `abstract(uri)` -> L0 (~140 chars, 1-line summary)
  - `overview(uri)` -> L1 (~500 chars, structured overview + metadata)
  - `read(uri)` -> L2 (full verbatim record/content + optional explicit read callback for trajectory attribution)
- **Category-Aware Time-Decay & Hotness Scoring**:
  - Evergreen categories (`preference`, `profile`, `procedure`, `skill`): decay factor = `1.0`.
  - Temporal categories (`event`, `fold`, `case`, `fact`): exponential half-life decay `exp(-ageDays * ln(2) / halfLifeDays)`.
  - Hotness boost: `1 + 0.15 * ln(1 + accessCount)` with recency bonus.

## Module 2: `src/ai/retrieval-intent-planner.ts`

- **Deterministic Bilingual (Arabic + English) Turn Intent & Query Planner**:
  - Classifies inbound turn into `skip_trivial` (greetings, acks, emojis-only) vs `targeted_retrieval`.
  - Emits `QueryPlan`: `{ shouldRetrieve, reason, intentClass, queries: TypedQuery[] }`.
  - Each `TypedQuery` specifies `contextType` (`memory` | `fold` | `experience` | `skill`), `queryText`, `targetLevel` (`0` | `1` | `2`), `limit`, and `eventsTimeDecayProtection`.

## Module 3: `src/domain/experience-ledger.ts`

- **SQLite Persistence** (`experience_cases` and `experience_trajectories` tables in `db.ts`):
  - `recordExperienceCase(...)`: Upserts reusable situation/resolution cases with L0 abstract, L1 overview, L2 strategy, and `taskSignature`.
  - `recordTrajectory(...)`: Logs `(chatId, intent, toolsUsed, explicitReadUris, injectedUris, outcome, durationMs)` and updates the linked experience's outcome distribution (`success`, `partial`, `failed`, `escalated`, `corrected`).
  - `recallExperiences(...)`: Searches cases using Arabic-normalized token matching + empirical success-rate weighting.
  - `getOutcomeDistribution(experienceUri)`: Returns exact counts per outcome and total linked trajectories.

## Module 4: Agentic Harness & MCP Tools

- `src/agent/context-harness-tools.ts`: Registers `context.find`, `context.abstract`, `context.overview`, `context.read`, `experience.recall`, and `experience.record_outcome` into `ToolRegistry` (and `ModeratorAgent` turn execution).
- `src/mcp/tools/context-db.ts`: Exposes `whatsapp_context_find`, `whatsapp_context_inspect`, `whatsapp_plan_retrieval`, `whatsapp_experience_recall`, and `whatsapp_experience_stats` on the MCP server.

## Module 5: `ModeratorAgent` Integration (`src/ai/moderator-agent.ts`)

- Runs `planRetrievalIntent()` before hitting memory/graph stores.
- Skips redundant memory/graph queries on trivial turns (`shouldRetrieve === false`).
- Injects compact L0/L1 tiered context + top recalled proven experience when `shouldRetrieve === true`, while allowing the model to drill down to L2 via `context.read` / `context.overview` tools.
