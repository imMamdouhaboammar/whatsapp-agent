# Context & memory: UI and compression execution audit

Date: 2026-12-07
Scope: conversation context dialog, its header trigger, REST compression lifecycle, and existing context-fold worker. Preserve source messages, current memory eligibility policy, authorization, provider configuration, shared product palette and existing automatic/MCP folding behavior.

## Baseline

Live read-only local Chromium audit at localhost:3000: the original dialog had no actual tabs, three controls below 43px, and one long body containing overview and search. At 320px, the 667px body was constrained to 389px. Screenshots /tmp/wa-context-before-{1440,390,320}.jpg contain private account information and remain outside Git. No live compression was triggered in the baseline.

## Findings and fixes

| ID | Severity | Evidence / cause | Remediation |
| --- | --- | --- | --- |
| CM-01 | P1 | POST fold-now returned 202 scheduled and discarded the worker result. | Return bounded job identifier, preserve 202 acceptance, add authenticated chat-scoped GET fold-jobs/:jobId. |
| CM-02 | P1 | Worker returned null for provider failure, no eligible history and queue saturation. | Distinguish completed, no_eligible, failed, partial, busy; preserve old background/MCP fold-or-null interface. |
| CM-03 | P1 | Modal refreshed immediately after acceptance, before completion. | Poll real job state and publish terminal context metrics to conversation header and modal. |
| CM-04 | P1 | No processing indicator or confirmed outcome. | Persistent footer feedback with spinner, completion details (persisted fold tier and source message count), neutral no-eligible state and explicit failure. |
| CM-05 | P1 | Repeated clicks could overlap operations. | Synchronous UI lock, disabled actions during work, server-side deduplication for the same chat. |
| CM-06 | P1 | A failure while coalescing later tiers could mask an already saved earlier summary. | Report partial outcome and retain persisted fold metadata; source history preserved. |
| CM-07 | P1 | A failed status request could be confused with a failed compression. | Unverified outcome, retain job ID and offer Check progress; bounded polling window and cleanup. Expired job record explicitly distinguished. |
| CM-08 | P2 | Budget, tiers and search all shared one scroll region; search was below fold at smaller heights. | Accessible Overview and Memory search tabs; independent search result area. |
| CM-09 | P2 | Three undersized interactive controls. | 44px close/footer/search controls; content-aware action sizing and stacked mobile footer. |
| CM-10 | P2 | Header Context percentage showed compression ratio instead of context use. | Show estimated context usage relative to target budget, label savings independently. |
| CM-11 | P2 | Estimated metrics were not clearly labelled as estimates. | Explicit estimates, distinct savings and usage, explain originals and recent messages preserved. |
| CM-12 | P2 | Feedback was below long scroll content. | Feedback next to footer action, accessible live status and alert. |
| CM-13 | P2 | Search accepted more than backend's 200-character limit and lacked a clear pending state. | Bound input and action, visible searching state, separate search errors and no-match state. |
| CM-14 | P2 | Long button/tab labels could wrap or clip at mobile sizes. | Single-line control labels, responsive stacking without font shrink; verify actual text ranges. |
| CM-15 | P2 | Error/notice text stored in active language. | Bilingual feedback translated at render; preserve RTL direction. |
| CM-16 | P2 | Dialog could close while compression was in progress, losing feedback. | Prevent dismissal during active request/poll; allow retry or dismissal when outcome unverified. |

## Verification

- RED: two new backend cases failed before implementation; two UI contract/SSR tests failed before implementation.
- Backend focused suite: 27 pass, 0 fail (context-fold, context-fold-integration, context-fold-3tier-acp, dynamic-context-window). Owner protection and cross-chat job denial verified. Backend typecheck exit 0.
- UI: bun run build exit 0, bun test:ui 108 pass, 0 fail. Existing Vite test warning about occupied WebSocket port is unrelated. git diff --check passed.
- Real Chromium on the Mac against a separate local Bun process using the actual createApiServer, ContextFoldEngine and in-memory SQLite MemoryStore, actual built UI, and a deterministic injected summarizer (no external provider calls). Three synthetic chats: 20 eligible messages, 3 recent messages, 20 messages with simulated provider failure. No real customer mutations or WhatsApp sends.
- Browser clicked Compress context, observed pending spinner and disabled action, awaited completed result, verified 10 messages covered, one saved fold and retrieved its content via real memory search. Database/API check: eligible chat 1 fold, failure chat 0, short chat 0. Backend integration also verifies all 20 original messages remain.
- Browser verified no-match search, no-eligible state, provider failure and enabled retry. Keyboard ArrowLeft tab navigation and Escape dismissal verified after waiting for UI update.
- 12 responsive combinations: both tabs at 1440x900, 390x844, 320x700, both EN/AR. Zero horizontal overflow, zero measured buttons/inputs below 43px, all measured short labels on a single line and not clipped. Active tab color/border confirmed after transition. Reviewed desktop before, processing/completed and mobile screenshots.
- Fixture scripts/logs on Mac: /tmp/wa-context-fixture-server.ts, /tmp/wa-context-browser-qa.py, /tmp/wa-context-browser.log. Screenshots /tmp/wa-context-after-*.jpg, /tmp/wa-context-processing.jpg, /tmp/wa-context-completed.jpg. Fixture server uses an in-memory database and is stopped after QA.
- Existing running localhost:3000 process uses bun run src/index.ts, not watch mode. New UI build is on disk, but live Backend requires normal restart to pick up job routes; did not interrupt active WhatsApp session. External Gemini/provider execution on live account remains unverified.
- Context token/savings estimates retain existing backend estimation model; successful folding archives a historical summary, not necessarily a decrease in active prompt usage (prior raw history may not have been in active prompt). Job results are in-process and bounded; restart/eviction may expire them. No guarantee of actual billed token savings, persistence of job records across restarts, or completion of every eligible historical epoch in a single job. Partial/queue-full/timeout states implemented but not fully exercised in browser.
- Context7 React, Radix and Playwright docs consulted; Superpowers, Impeccable, Anti-Slop Engineering, Shiro, ShapeUI and Review guidance used. Spectrum S2 is not a project dependency; no migration or literal S2 audit. No new dependency.

## Files

- src/domain/context-fold-engine.ts
- src/server/api.ts
- tests/context-fold.test.ts
- tests/context-fold-integration.test.ts
- ui/src/api/client.ts
- ui/src/api/response-contracts.ts
- ui/src/components/ContextCompressionModal.tsx
- ui/src/components/ToolDialog.tsx (optional scoped class)
- ui/src/components/ChatThread.tsx
- ui/src/components/layout/context-memory.css
- ui/tests/context-compression-ui.test.mjs

No global palette change, unrelated page redesign, commit or push. Existing working-tree changes preserved.

## Follow-up: real Vertex provider failure

After activation, user observed terminal failed compression. Live logs contained HTTP 429 for gemini-4-neon. Reproduced with synthetic history and the original summarizer through the configured Vertex client: response text length 0, JSON parse failed. Exact original finish reason was not captured; later probes confirmed thinking-token consumption and valid JSON with 4096 allowance. Added explicit structured response schema, 4096 output allowance and a single bounded invalid-output retry at 8192; still reject repeated invalid responses. Added sanitized failure category/status logs without chat content. New tests reproduced both failures before the fix. Focused backend suite 29 passed, backend typecheck passed. Real Vertex end-to-end synthetic compression with in-memory SQLite succeeded despite HTTP 429 on primary model and fallback to gemini-3.8-flash: 1 persisted fold, 10 messages covered, all 20 originals preserved. No real conversation compressed. No global model/provider switch. Higher output allowance may permit higher billed output/thinking usage; bounded retry only for malformed output.
