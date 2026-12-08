# Clean-Room Architecture Spec: Ruflo-Inspired Backend & Harness Upgrade

## Design Principles

- **Zero New UI Pages:** Pure backend, domain engine, AI harness (`ToolRegistry`), and MCP server upgrades.
- **Bilingual Native (Arabic + English):** All query expansion, intent matching, and team/conflict summaries support Egyptian/Modern Standard Arabic and English seamlessly.
- **Fail-Closed & Deterministic:** SQLite ACID persistence, `scrubCredentials` on all distilled memories, strict input validation, and bounded concurrency.

## Module 1: `src/domain/smart-retrieval.ts`

- `SmartRetrievalEngine`: Wraps `ContextTierEngine.find()` with:
  1. `expandQueries(query)`: Deterministic bilingual template expansion (Arabic normalization + intent synonyms, max 3 variants).
  2. `reciprocalRankFusion(lists, k=60)`: Combines rankings across query variants.
  3. `mmrRerank(candidates, lambda=0.7, limit)`: Penalizes near-duplicate content using normalized token-Jaccard similarity.
  4. `domainRoundRobin(candidates, limit)`: Ensures balanced coverage across `memory`, `dossier`, `fold`, and `experience`.

## Module 2: `src/domain/memory-consolidator.ts`

- `MemoryConsolidator`:
  - `consolidate(brandId, opts)`: Runs `sweepExpired` -> `dedupExperiences` -> `detectContradictions`.
  - `judgeAndDistill(input)`: Scores trajectory quality (`0..1`) from outcome, tool efficiency, and user feedback; distills high-quality trajectories ($\ge 0.6$) into `ExperienceLedger` after `scrubCredentials`.
  - `detectContradictions(brandId, chatId?)`: Flags conflicting active rules/memories (e.g., opposing preferences or negated directives on the same topic).

## Module 3: `src/agent/task-switch-engine.ts`

- SQLite tables (`task_claims`, `task_dependencies`, `task_checkpoints`) in `data/task-claims.sqlite` (or `:memory:`):
  - `createAndClaimTask(input)`: Creates a task with priority (`urgent | high | normal | low`), required capabilities, and optional dependencies.
  - `pauseAndSwitch(fromTaskId, toTaskId, checkpoint)`: Atomically snapshots `fromTaskId` (`summary`, `pendingIntent`, `nextStep`, `contextUris`) and activates `toTaskId`.
  - `resumeTask(taskId)`: Restores full checkpoint state and marks task `active`.
  - `addDependency(taskId, dependsOnTaskId)`: Enforces DAG cycle detection (DFS) before persisting.
  - `recommendAssignee(roster, requiredCapabilities, nowMs)`: MoE-inspired scorer combining role/alias match, active load penalty, working-hours availability, and historical completion rate.
  - `markStealable(taskId, reason)` & `stealTask(taskId, newAssigneeId, actorId)`: Enables work-stealing on stalled/sick-leave/overloaded tasks.
  - `rebalanceOverloaded(roster, maxActivePerMember, nowMs)`: Identifies overloaded members and proposes/executes safe reassignments.

## Module 4: `src/agent/conversation-initiator.ts`

- SQLite table (`initiated_conversations`) in `data/initiated-conversations.sqlite` (or `:memory:`):
  - `initiate(input)`: Validates target `chatId`, enforces cooldown/dedup (`chatId + purpose`) and optional quiet-hours/opt-out check, dispatches message via `sendDirectMessage`, records goal/expected-reply metadata, and optionally links a `CeoFollowUpThread` or `TaskClaim`.
  - `correlateInboundReply(chatId, messageText, nowMs)`: Matches incoming replies to open initiated conversations and transitions state (`sent -> replied -> resolved`).
  - `initiateBatch(inputs)`: Bounded-concurrency fan-out with jittered delay.

## Module 5: `src/agent/team-coordinator/executive/team-consensus-engine.ts`

- SQLite table (`team_consensus_proposals`, `team_consensus_votes`):
  - `proposeDecision(input)`: Creates a weighted/quorum proposal among specified roster members (`requiredQuorum`, `weights`, `options`).
  - `castVote(proposalId, voterChatId, optionKey, reason?)`: Records vote, computes weighted tally, and auto-resolves if quorum threshold is met.
  - `detectDeadlocks(threads, taskClaims)`: Detects circular waiting (`A -> B -> A`) or staff overload bottlenecks and emits structured `DeadlockReport[]` with A/B resolution options.

## Module 6: Harness & MCP Integration

- `src/agent/ruflo-harness-tools.ts`: Registers `memory.smart_search`, `memory.consolidate`, `task.claim`, `task.switch`, `task.resume`, `task.recommend_assignee`, `task.steal`, `task.rebalance`, `chat.initiate`, `team.consensus_propose`, `team.consensus_vote`, `team.detect_deadlocks` into `ToolRegistry`.
- `src/mcp/tools/team-and-tasks.ts`: Exposes MCP tools `whatsapp_memory_smart_search`, `whatsapp_memory_consolidate`, `whatsapp_task_switch`, `whatsapp_task_manage`, `whatsapp_chat_initiate`, and `whatsapp_team_consensus` in `extendedMcpTools`.
- `src/ai/moderator-agent.ts`: Upgrades `ContextTierEngine` recall path to use `SmartRetrievalEngine` for RRF + MMR diversity context injection.
