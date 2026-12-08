# Inbox and AI assistant: browser QA and remediation

Date: 2026-12-07
Route: <http://localhost:3000/>
Scope: chat directory, chat workspace, and right-side assistant (Review and Memory & style); preserve existing palette, font, routing, API contracts, and conversation SSE. No actual customer writes, messages, voice notes, or tool execution.

## Baseline evidence

Local isolated Chromium via installed Python Playwright on the Mac. Live GET-only session returned 196 chats and 196 rendered snippets. Desktop at 1440x900 and 1280x800: Review had 3 undersized controls and Memory & style had 11 (height <43px). No horizontal document overflow. Initial mobile baseline navigation was interrupted by the harness trying to click the hidden list while in chat mode, not by a confirmed product defect. Screenshots: /tmp/wa-inbox-before-{1440,1280}-{0,1}.jpg. The baseline desktop Memory screenshot and later desktop/mobile screenshots were visually inspected. Keep all screenshots outside Git because they may contain real chat information.

## Findings and remediation

| ID | Priority | Evidence / cause | Remediation / verification |
| --- | --- | --- | --- |
| IN-01 | P2 | Every chat row included a snippet and timestamp, contrary to requested compact directory. | Remove both from rendered row; retain avatar/name, unread count, exceptional review/mode/predictive indicators. 196 snippets to zero; ordinary measured row 48px. |
| IN-02 | P2 | Empty Unread filter displayed generic no-chats/link-device advice. | Dedicated unread empty state. |
| IN-03 | P2 | Search and filter control heights below 44px. | 44px search and filters; preserve search across names, IDs and last-message content. Fixture proves hidden snippet still searchable. |
| IN-04 | P2 | Equal-width filter buttons and wrapping caused Needs review to split across lines (observed after first pass and reported by user). | Content-aware flex sizing, smaller gaps, nowrap at existing 13px size. Actual text range measurements in eight viewport/locale scenarios with a pending-count fixture: all three filter labels exactly one line; no clipping or horizontal filter overflow. |
| IN-05 | P2 | Assistant tab and action labels could wrap unnecessarily; memory Add action could shrink. | Content-aware tab sizing, nowrap short action labels, flexible memory heading text. Long user content may still wrap. |
| IN-06 | P1 | Assistant rendered non-pending draft records as actionable if supplied by data source. | Filter pending status at rendering/action boundary; align global pending counters. Regression test. |
| IN-07 | P1 | Blank edited reply allowed approval and voice actions. | Disable and guard empty text drafts while preserving valid tool-call drafts. Tool action name explicitly disclosed in review. |
| IN-08 | P1 | Failed draft action could remove a draft if HTTP success returned success:false. | Check response success before removing; fixture failure retained draft and edited text. |
| IN-09 | P1 | Draft operation used React state alone for in-flight guarding. | Synchronous ref lock and disabled editing/actions while pending. |
| IN-10 | P1 | Initial or failed memory reads presented invented empty facts/preferences and a Casual selection. | Explicit loading/error/retry with no writable controls until verified snapshot. Fixture 503 and recovery passed. |
| IN-11 | P1 | Style changed optimistically and stayed selected after failure. | Apply server-confirmed style only, check success, and serialize memory writes. Fixture success:false retained previous style; successful retry changed it. |
| IN-12 | P1 | Add memory handled non-credential rejection as success; server returns only newly saved record. | Require saved status, merge confirmed new items without losing old records, refresh canonical snapshot. Fixture preserved original and new memory. |
| IN-13 | P1 | Delete/fact/commitment writes did not consistently check success; concurrent writes could conflict. | Shared guarded write handler, response checks and disabled controls. No live writes executed. |
| IN-14 | P2 | Explicit memory form relied on placeholder; empty save actions enabled; editor opening lacked focus. | Accessible names, autofocus, disable empty and busy submissions; explicit expanded state. |
| IN-15 | P2 | Errors appeared after long inspector content. | Error displayed before scroll area, visible without searching the whole pane. |
| IN-16 | P2 | Memory reads ran on Review even when not needed. | Read only while memory tab is active; preserve refresh on relevant decision change and manual refresh; ignore obsolete responses and defer reads during mutations. |
| IN-17 | P2 | Inspector had small close button, tabs, tone options, Add buttons and review actions. | 44px targets, consistent text sizes, two-column tone controls, responsive form wrapping. Initial post-fix live matrix: zero measured undersized inspector buttons. |
| IN-18 | P2 | Inline 11px routing trace and opaque Jev label. | Local mono trace with wrapping, translated Routing label, 12px text. |
| IN-19 | P2 | Closing/reopening topbar assistant reset selected tab; no explicit Escape shortcut or focus restoration. | Preserve current tab on toggle, Escape close and focus restoration; fixture tested reopening Memory & style. |
| IN-20 | P2 | Selected chat and assistant controls drifted from Warm Paper & Forest Slate semantic tokens. | Local CSS refinement only; no global token or font changes. |

## Verification

- RED: three new locale SSR regression tests failed against original implementation; original 103 tests passed. Updated former assertion requiring a message preview because it conflicted with the new product requirement.
- GREEN: final bun run build exit 0; bun test:ui 106 passed, 0 failed; git diff --check passed. Existing Vite test warning about WebSocket port 24678 in use is not a failing test.
- Live read-only browser matrix: two assistant tabs x four viewports (1440x900,1280x800,390x844,320x700) x English/Arabic = 16 scenarios, completed and rerun after final label and behavior refinements, final exit 0. Zero document horizontal overflow, zero measured undersized visible assistant buttons, zero unlabelled visible assistant inputs; 196 rows, zero snippet/time elements, ordinary row 48px. Desktop dock and narrower overlay tested.
- Final fixture: eight viewport/locale combinations with pending review count. Range.getClientRects confirmed one line for All, Unread, Needs review and their Arabic translations, no filter overflow or clipped label. Search by hidden snippet, no-match search, unread and review filters, blank edited reply blocked, approval failure retained draft/edit, memory 503 error and retry, style false-success rollback, confirmed style update, add memory preserved prior item, Escape close and reopen retained tab. All fixture write requests intercepted, all other non-read API requests blocked. No real writes.
- Artifacts on Mac: /tmp/wa-inbox-after.py, /tmp/wa-inbox-after.log, /tmp/wa-inbox-final-browser.log, /tmp/wa-inbox-interactions.py, /tmp/wa-inbox-interactions.log; private screenshots /tmp/wa-inbox-after-*.jpg.
- Remaining verification: actual outbound approval/reject/voice, MCP tool approval execution, memory delete/fact/commitment mutations, message composer delivery, real SSE under adversarial concurrency, full keyboard/modal focus-trap and WCAG conformance not certified. No full backend suite run. This was a targeted inbox/assistant audit, not a full messaging transport audit.
- Read-only Unslop audit reported four repository-level findings (brain icon and missing harness recommendations). No unrelated repair. Context7 React and Playwright docs consulted; Superpowers, Impeccable, Anti-Slop Engineering, Shiro, ShapeUI and Review guidance applied. Spectrum S2 is not a project dependency, so no Spectrum implementation audit or migration performed.

## Changed files

- ui/src/components/ChatList.tsx
- ui/src/components/ModeratorDrawer.tsx
- ui/src/components/DashboardCockpit.tsx
- ui/src/components/layout/inbox-saas.css
- ui/tests/locale-ssr.test.mjs
- docs/qa/2026-12-07-inbox-assistant-ui-audit.md

Existing unrelated working-tree changes preserved. No new dependency, global palette change, backend change, commit or push.
