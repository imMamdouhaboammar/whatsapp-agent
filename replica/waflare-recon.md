# Clean-Room Recon: `ridloabelian/waflare` → `whatsapp-agent`

## 1. Source & Scope

- **Reference Repository**: `https://github.com/ridloabelian/waflare` (MIT, zero-dependency TypeScript Cloudflare Worker + Node 22).
- **Target Project**: `whatsapp-agent` (Bun + Hono + Baileys/Meta Cloud + Supabase/SQLite + React/Lobe UI + MCP).
- **Objective**: Extract clean-room architectural primitives, security guards, compliance calculators, and agentic MCP tools missing from `whatsapp-agent`.

## 2. Reference 8-Pillar Inventory vs `whatsapp-agent` Coverage

| Waflare Pillar | Key Capabilities | `whatsapp-agent` Status | Clean-Room Opportunity |
| --- | --- | --- | --- |
| **1. Gateway, Multiplexer & SDK** | Meta webhook HMAC-SHA256, `message_id` dedup, anti-ban token bucket + typing jitter, webhook fan-out, omnichannel dispatcher | Has Meta webhook (`src/transport/meta-cloud-api.ts`), `HumanRateLimiter` (`src/domain/rate-limiter.ts`), `WebhookEndpoint` (`src/crm/webhook-dispatcher.ts`) | Already strong; keep existing implementations |
| **2. Dual-Mode MCP & Vault** | 28 MCP tools, `MCP_READ_ONLY` lock, PBKDF2 + AES-256-GCM vault | Has 27 MCP tools (`src/mcp/server.ts`) with `readOnly` lock | Expand MCP surface with new read-only security, compliance, usage, and SQL tools |
| **3. Self-Hosted CRM & Compliance** | 24h Meta Customer Service Window calculator, CTWA ad attribution, multilingual STOP/opt-out guard, `live`/`dry_run`/`shadow` automation modes | Has `CrmStore` & `AutomationRule` (`src/crm/`); 24h check buried in `broadcast-orchestrator.ts` | **Extract unified `ComplianceGuard`** (24h window calculator, STOP/opt-out multilingual guard, CTWA attribution parser) + API + MCP tool |
| **4. Autonomous AI, `/sql` vs `/rag` & Ledger** | Multi-LLM failover, micro-USD token & cost ledger (`UsageLedger`), guardrailed read-only `SELECT` SQL, hybrid BM25+Cosine RAG | Has `ModelRouter` & Arabic-normalized BM25+ + Graph RRF; lacks unified `UsageLedger` and read-only SQL guardrail | **Add `UsageLedger`** (micro-USD cost tracking & budget guard) + **`SqlGuardrail`** (read-only `SELECT` validator & safe query runner) |
| **5. Multimodal Voice & Audio** | Whisper STT + ElevenLabs Opus TTS | Has `AudioTranscriber` + `workers/media-python` + VoiceNotesSettings | Already strong |
| **6. Approval-Gated Ops & AI Traffic Radar** | Approval-gated ops queue, AI referral (`chatgpt.com`, `perplexity.ai`, `claude.ai`) vs crawler (`GPTBot`, `ClaudeBot`) classifier | Has `TeamCoordinator` approvals; lacks AI referral/crawler traffic radar for `/start` & `/lp/*` | **Add `AiTrafficRadar`** to classify AI referrals & crawlers hitting public funnel/landing routes |
| **7. E2EE Key Transparency Auditor** | Cloudflare Plexi (`whatsapp.key-transparency.v1`) `<epoch>/<64-hex>` root verification with offline snapshot fallback | **Missing** | **Add `KeyTransparencyAuditor`** (`src/security/key-transparency.ts`) + `/api/security/key-transparency` + MCP tool |
| **8. Web Command Center** | 6-tab console (`/admin`) + Smart-Glasses HUD (`/glasses`) | Has React + Lobe UI `DashboardCockpit` + `CrmHubPage` + `TeamCoordinatorPage` | Surface new compliance/usage/security APIs cleanly without UI bloat |

## 3. Non-Redundant Prioritized Build List

| ID | Feature | Priority | Rationale |
| --- | --- | --- | --- |
| **F1** | **E2EE Key Transparency Auditor** (`src/security/key-transparency.ts`) | Must | Zero-dependency security audit against Cloudflare Plexi `whatsapp.key-transparency.v1` with `<epoch>/<64-hex>` validation and offline fallback. |
| **F2** | **CRM Compliance Guard: 24h Window, STOP Opt-Out & CTWA Attribution** (`src/crm/compliance-guard.ts`) | Must | Unifies Meta 24h window calculation, multilingual STOP/opt-out detection (EN/AR/ID), and CTWA ad attribution normalization into one canonical module. |
| **F3** | **AI Usage & Micro-USD Cost Ledger** (`src/ai/usage-ledger.ts`) | Must | Tracks prompt/completion tokens and micro-USD spend per model/provider/chat with configurable budget caps (`canAfford`). |
| **F4** | **Read-Only SQL Guardrail** (`src/domain/sql-guardrail.ts`) | Should | Enforces single-statement read-only `SELECT` validation (blocking DDL/DML, comments, `PRAGMA`, `UNION`, multi-statements) for safe agentic DB inspection. |
| **F5** | **AI Traffic Radar** (`src/server/ai-traffic-radar.ts`) | Should | Classifies inbound HTTP traffic on public funnel/landing routes into AI referrals vs AI crawlers with bounded ring-buffer telemetry. |
| **F6** | **MCP & Hono API Integration** | Must | Exposes `whatsapp_audit_key_transparency`, `whatsapp_check_reply_window`, `whatsapp_get_usage_summary`, and `whatsapp_query_sql_readonly` (all `readOnly`-safe) + REST endpoints in `src/server/api.ts`. |
