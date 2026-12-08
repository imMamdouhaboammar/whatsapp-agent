# Clean-Room Recon: `ruvnet/ruflo`

**Target Repository:** `https://github.com/ruvnet/ruflo`  
**Recon Date:** 2026-12-07  
**Scope:** Backend AI harness, memory/evolution, task switching, proactive initiation, team orchestration, and conflict resolution.

## 1. Core Architectural Primitives Extracted

| Domain | Ruflo Module | Core Mechanism | Applicability to `whatsapp-agent` |
| --- | --- | --- | --- |
| **Smart Retrieval** | `v3/@claude-flow/memory/src/smart-retrieval.ts` (ADR-090) | Template query expansion (zero-LLM) -> multi-query fan-out -> Reciprocal Rank Fusion (RRF, $k=60$) -> recency decay -> MMR diversity re-ranking ($\lambda=0.7$) -> session round-robin | Upgrades `ContextTierEngine` so `ModeratorAgent` avoids redundant near-duplicate memories in context. |
| **Memory Consolidation** | `v3/@claude-flow/memory/src/consolidator.ts` (ADR-125) & `memory-graph.ts` | Periodic `sweepExpired()` -> `dedup()` (hash + similarity $\ge 0.85$) -> `compact()` + PageRank/community graph importance | Prevents `ExperienceLedger` and `MemoryStore` bloat; merges duplicate cases and detects contradictions. |
| **Self-Learning Loop** | `v3/@claude-flow/neural/src/reasoning-bank.ts` & `sona-manager.ts` | 4-step `RETRIEVE -> JUDGE -> DISTILL -> CONSOLIDATE` loop with trajectory quality scoring ($\ge 0.6$) and contradiction detection | Enables automatic distillation of successful WhatsApp conversations/resolutions into `ExperienceLedger`. |
| **MoE Task Routing** | `v3/@claude-flow/neural/src/moe-router.ts` & `swarm/src/queen-coordinator.ts` | Top-$k$ specialist gating, capability scoring, auxiliary load-balance penalty, online reward updates | Routes tasks to the best `TeamRosterMember` by role match, current load, working hours, and historical success. |
| **Claims & Task Switching** | `v3/@claude-flow/claims/src/` (ADR-016) & `task-orchestrator.ts` | Lifecycle (`active \| paused \| handoff-pending \| review-requested \| blocked \| stealable \| completed`), DAG dependencies, work-stealing with contest windows, load rebalancing | Enables instant task switching with context checkpoints (`pauseAndSwitch` / `resumeTask`) and overload rebalancing. |
| **Communication & Consensus** | `v3/@claude-flow/swarm/src/message-bus.ts` & `consensus/` | Priority-queued message bus with acks/retries; weighted/quorum consensus engine for multi-agent dispute resolution | Powers proactive `ConversationInitiator` (anti-spam + reply correlation) and `TeamConsensusEngine` (weighted team polls + deadlock detection). |

## 2. Gaps Identified in `whatsapp-agent`

1. `ContextTierEngine` currently uses single-query linear scoring without RRF fusion, MMR diversity, or domain round-robin.
2. `ExperienceLedger` lacks automated deduplication, TTL sweep, contradiction detection, and trajectory quality judging.
3. No stateful **task switching / context checkpointing** exists when an operator or AI pivots between threads/tasks.
4. No **proactive conversation initiation** engine exists with cooldowns, compliance guards, and reply-to-goal correlation.
5. `ConflictMediator` only inspects Peer B's last 12 messages; it lacks multi-party weighted consensus/voting and dependency deadlock detection.
