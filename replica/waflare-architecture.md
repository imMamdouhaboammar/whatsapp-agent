# Clean-Room Architecture Spec: Waflare-Inspired Capabilities for `whatsapp-agent`

## 1. Stack Alignment

- **Runtime**: Bun (`>=1.3.0`) + TypeScript (`strict: true`, `noUnusedLocals`).
- **HTTP Server**: Hono (`src/server/api.ts` and modular route registrars).
- **MCP Server**: `@modelcontextprotocol/sdk` (`src/mcp/server.ts`), preserving `READ_ONLY_TOOLS` enforcement.
- **Persistence**: In-memory bounded stores + SQLite (`src/domain/db.ts`) read-only query bridge.

## 2. Module Contracts

### F1: E2EE Key Transparency Auditor (`src/security/key-transparency.ts`)

- **Function**: `auditKeyTransparency(options?: { plexiBaseUrl?: string; namespace?: string; fetchImpl?: typeof fetch; allowFallback?: boolean; timeoutMs?: number }): Promise<KeyTransparencyReport>`
- **Helper**: `parseKeyTransparencyRoot(root: string | null | undefined)` -> validates `^(\d+)/([0-9a-fA-F]{64})$`.
- **Resilience**: Bounded fetch timeout (`AbortSignal.timeout`), explicit `sourceMode: 'live_plexi' | 'snapshot_fallback'`, never swallows errors silently when `allowFallback: false`.

### F2: CRM Compliance Guard (`src/crm/compliance-guard.ts`)

- **Constants**: `META_SERVICE_WINDOW_MS = 24 * 60 * 60 * 1000`.
- **Functions**:
  - `getReplyWindowStatus(lastInboundAtMs: number, now?: number): ReplyWindowStatus`
  - `isOptOutMessage(text: string): boolean` (normalized exact-keyword match for EN/AR/ID opt-out tokens)
  - `canSendFreeformMessage(input: { lastInboundAtMs: number; optedOut?: boolean; now?: number }): FreeformEligibility`
  - `extractCtwaAttribution(referral: unknown): CtwaAttribution | null`

### F3: AI Usage & Micro-USD Cost Ledger (`src/ai/usage-ledger.ts`)

- **Class**: `AiUsageLedger` (bounded ring buffer, max `10_000` records, $O(1)$ eviction).
- **Methods**: `calculateMicroUsd(model, promptTokens, completionTokens)`, `record(entry)`, `getAccountSpendMicroUsd(accountId)`, `canAfford(accountId, budgetMicroUsd)`, `summary(accountId?)`.
- **Pricing**: Built-in rate table for Gemini, OpenAI, Anthropic, Groq, and local/rules (`0` cost) with safe default fallback.

### F4: Read-Only SQL Guardrail (`src/domain/sql-guardrail.ts`)

- **Function**: `validateReadOnlySql(sql: string, allowedTables?: ReadonlySet<string>): SqlValidationResult`
- **Rules**: Single statement only; reject `;`, `--`, `/*`, `*/`; must start with `SELECT`; block `INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|REPLACE|TRUNCATE|ATTACH|DETACH|PRAGMA|VACUUM|EXEC|EXECUTE|UNION|INTO`; optional table allowlist check against `FROM` / `JOIN` identifiers.
- **Runner**: `executeReadOnlySql(db: Database, sql: string, options?: { maxRows?: number; allowedTables?: ReadonlySet<string> })` (enforces `LIMIT` cap <= 100).

### F5: AI Traffic Radar (`src/server/ai-traffic-radar.ts`)

- **Function**: `classifyAiTraffic(request: Request): AiTrafficClassification`
- **Class**: `AiTrafficRadar` (bounded ring buffer of max `500` events + counters by source and kind: `ai_referral` | `ai_crawler`).

### F6: API Routes & MCP Tools

- **API Routes** (`src/server/ops-security-routes.ts` mounted from `src/server/api.ts`):
  - `GET /api/security/key-transparency`
  - `GET /api/crm/contacts/:chatId/compliance`
  - `GET /api/ai/usage`
  - `GET /api/ops/ai-traffic`
  - `POST /api/ops/ai-traffic/inspect`
- **MCP Tools** (`src/mcp/server.ts`, all added to `READ_ONLY_TOOLS`):
  - `whatsapp_audit_key_transparency`
  - `whatsapp_check_reply_window`
  - `whatsapp_get_usage_summary`
  - `whatsapp_query_sql_readonly`
