# OpenViking Clean-Room Recon (`volcengine/OpenViking`)

## Core Architecture Primitives Extracted

1. **Filesystem Context Paradigm (`viking://`)**:
   - Unifies memories, resources, skills, and session archives under deterministic hierarchical URIs (`viking://user/<id>/memories/...`, `viking://resources/...`, `viking://agent/skills/...`).
   - Eliminates flat vector-bucket sprawl by organizing context into navigable directories and leaf artifacts.

2. **Three-Tier Progressive Context Loading (`L0` / `L1` / `L2`)**:
   - **L0 (`.abstract.md`)**: One-sentence ultra-compact summary for fast relevance triage and directory routing.
   - **L1 (`.overview.md`)**: Core structured summary and usage scenarios for planning and bounded prompt injection.
   - **L2 (Full Body)**: Verbatim source content loaded lazily only when L0/L1 indicate genuine need.

3. **Intent-Driven Retrieval & Query Planning (`IntentAnalyzer` + `QueryPlan`)**:
   - `find()`: Direct semantic/vector search without session context or query expansion.
   - `search()`: Conversational retrieval that runs `IntentAnalyzer` first. On greetings, small talk, or turns where existing context is sufficient, it emits **0 queries**, avoiding unnecessary memory injection and latency. When retrieval is needed, it emits typed `TypedQuery[]` targeting `memory`, `resource`, or `skill`.

4. **Hotness, Event Time-Decay & Rerank Separation**:
   - Temporal events apply time-decay (`events_time_decay_protection`) so recent events outrank stale ones, while evergreen preferences and entities retain full weight.
   - `RERANK_CANDIDATE_MULTIPLIER = 2` recalls `2x` candidates before optional model rerank, keeping raw recall/time scores distinct from rerank scores.

5. **Session Commit & Agent Evolution (`cases` + `trajectories` + `experiences`)**:
   - `session.commit()` archives raw messages synchronously (with SHA-256 integrity) and triggers background summary + memory extraction.
   - **Agent Evolution** extracts `cases` (situation + resolution) and `trajectories` (steps, explicit `read` vs passive injection attribution, and 5-state outcome distribution: `success`, `partial`, `failed`, `escalated`, `corrected`).
   - Explicit `read` attribution distinguishes experiences the agent deliberately consulted from background hook injections.

## Target Mapping to `whatsapp-agent`

| OpenViking Primitive | Existing `whatsapp-agent` State | Clean-Room Upgrade |
| :--- | :--- | :--- |
| `viking://` URI + L0/L1/L2 tiers | Flat prompt dump in `ModeratorAgent` (all facts, 8 enterprise results, 15 graph neighbors, 10 1-hop) | `ctx://` Virtual Context URI + `ContextTierEngine` (L0 abstract, L1 overview, L2 lazy detail) |
| `IntentAnalyzer` + `QueryPlan` | Unconditional `searchEnterpriseMemory` + graph lookup on every turn | `RetrievalIntentPlanner` (zero-LLM fast-path skipping greetings/acks, typed queries for real intents) |
| Event time-decay + hotness | `accessCount` / `lastAccessedAt` stored but not decay-weighted in retrieval | Category-aware half-life decay + `log1p(accessCount)` hotness scoring |
| `cases` + `trajectories` + `experiences` | `RsiCycleOrchestrator` evolves global rules only; no case/trajectory outcome ledger | `ExperienceEvolutionLedger` in SQLite (`experience_cases` + `experience_trajectories`) |
| Agentic navigation & MCP tools | `ToolRegistry` has Offer-Lab/Funnel/Sales; no tiered context or experience tools | `context.find`, `context.abstract`, `context.overview`, `context.read`, `experience.recall`, `experience.record_outcome` + MCP `context-db` tools |
