# Broadcast / Campaign Studio: browser QA and remediation

Date: 2026-12-07
Route: <http://localhost:3000/broadcast>
Scope: four existing wizard stages, campaign history, English LTR / Arabic RTL. Preserve the Warm Paper & Forest Slate palette, existing API contracts, permission confirmation, individual draft review, dispatch confirmation and SSE.

## Baseline evidence

The shared browser-use daemon and local Playwright MCP both timed out. Recovered with a separate local headless Chrome session via installed Python Playwright; did not close or reset the user's browser. Live application and broadcast list returned HTTP 200. Two existing campaigns were cancelled. Baseline screenshots at 1440x900, 390x844 and 320x700: /tmp/wa-bs-before-{1440,390,320}.jpg. Seven visible buttons in the initial brief were shorter than 43px. No baseline page horizontal overflow. Baseline screenshots reviewed for desktop brief; later-stage defects identified from implementation and server contracts, not a claim of full live baseline coverage.

## Findings

| ID | Priority | Evidence / root cause | Remediation / evidence |
| --- | --- | --- | --- |
| BS-01 | P1 | Preset click cleared goal and CTA even when populated. | Preserve both fields; fixture browser verified. |
| BS-02 | P1 | New campaign reset only name/goal/CTA, retaining media, tone, timing, filters and constraints. | Reset all campaign-specific state to defaults; fixture checked name and format. |
| BS-03 | P1 | Switching history or starting another campaign could silently discard the unsaved brief; unsaved recipient edits disabled navigation without a recovery path. | Explicit discard confirmation for these navigation actions; retain name corrections as unsaved state and provide discard control. |
| BS-04 | P1 | HTTPS regex accepted incomplete URL or embedded credentials. | Parse actual HTTPS URL and reject credentials; helper test and fixture validation. |
| BS-05 | P1 | Invalid quiet-hours timezone could be submitted despite server Intl validation. | Validate IANA-compatible timezone using Intl and integer window limits; test and fixture verified. |
| BS-06 | P1 | Generation handler did not independently enforce brief validity or window validity. | Repeat guards at action boundary without weakening recipient permission. |
| BS-07 | P2 | All busy operations on audience step appeared as Generating drafts, including audience preview. | Track preview vs generation separately. |
| BS-08 | P2 | Changing filters reset audience but retained excluded count state. | Clear preview metadata, selected recipients and permission together. Filter invalidation verified. |
| BS-09 | P1 | History GET failure could present empty campaigns as if there were none. | Distinct loading/error/empty states and Retry; independent history sequence guard. |
| BS-10 | P1 | Successful mutation followed by failed refresh was reported as generic action failure. | Preserve mutation success; refresh history and detail separately. |
| BS-11 | P1 | Failed detail refresh left launch controls usable with potentially stale state. | Stale warning, disable mutation/launch and recheck action handlers. Injected 503 and successful recovery verified. |
| BS-12 | P1 | Old SSE detail GET could overwrite new action result after lock released. | Epoch and request sequence guard; retain event listeners, update selected campaign and history summary. No adversarial delayed-SSE stress test performed. |
| BS-13 | P1 | Review edit controls depended only on recipient status, not campaign status allowed by backend. | Match draft/paused campaign and draft/approved/skipped recipient boundary. Helper regression test. |
| BS-14 | P1 | Paused campaigns could not return to review even though backend permits recipient edits. | Expose Back to review for paused campaigns; regenerate remains draft-only. |
| BS-15 | P1 | Skip could discard an unsaved message edit. | Disable Skip while text has unsaved changes; fixture verified. |
| BS-16 | P2 | Empty delivery status filter showed a blank list; replied filter excluded followed-up recipients. | Explicit no-match state and reply timestamp/status handling; fixture empty state verified. |
| BS-17 | P2 | No semantic label on progress list and no focus transition on step change; next arrow pointed right in RTL. | Named progress list, heading focus, RTL-aware arrow. |
| BS-18 | P2 | Seven visible controls shorter than 43px, per baseline measurements. | 44px controls and checkbox label targets; all measured visible buttons/non-checkbox inputs/selects at least 43px in final matrix. |
| BS-19 | P2 | On narrow screens history followed the entire form. | Collapsible history positioned before composer on narrow containers, no extra page-level tabs. |
| BS-20 | P2 | Header card, nested surfaces and preview bubble colors drifted from product tokens; campaign status lacked semantic distinctions. | Flat workspace/header, grouped history, product semantic bubbles, status colors and responsive grids. |
| BS-21 | P2 | Success notice remained in previous language after switching locale; observed in Arabic monitoring screenshot. | Store bilingual notice and translate at render; final browser matrix rerun. |

## Verification

- RED: four new UI/validation tests failed before implementation; GREEN: all four pass.
- Final bun run build exit 0, bun test:ui 103 passed, 0 failed, git diff --check clean.
- Live read-only history: 2 campaigns; opened existing cancelled campaign, rendered six monitoring metrics. Browser route blocked all non-GET/HEAD/OPTIONS requests in live session.
- Isolated fixture browser: intercepted all /api/broadcasts endpoints; non-GET requests to other APIs blocked. Synthetic audience, campaign and recipient only, no persisted server writes.
- Final layout matrix: 4 wizard stages x 3 widths (1440, 390, 320) x 2 locales = 24 combinations; correct active step and direction, zero horizontal overflow, zero unlabelled measured visible inputs, zero measured short buttons/non-checkbox inputs/selects. Screenshots /tmp/wa-bs-after-{1,2,3,4}-{1440,390}-{en,ar}.jpg; reviewed desktop brief/review and Arabic mobile monitoring. The final minor header/notice changes were followed by a second successful matrix run.
- Fixture interactions: preserved topic and CTA on preset, rejected incomplete media URL and invalid timezone, invalidated audience selection/permission after filter change, generated fixture draft, edited and approved recipient locally, blocked Skip with unsaved edit, moved to launch review, opened dispatch dialog and cancelled it, asserted zero approve endpoint calls, exercised empty delivery filter and detail HTTP 503/recovery, confirmed reset of campaign name and message format. See /tmp/wa-broadcast-browser-qa.py and /tmp/wa-bs-browser-final.log.
- Live screenshot /tmp/wa-bs-live-monitor.jpg and baseline screenshots contain real account data; keep outside Git.
- Not verified end-to-end: real generation/provider calls, actual dispatch, pause/resume/cancel mutations, name regeneration, media delivery, concurrent delayed SSE race, all discard dialog branches and WCAG conformance. Browser fixtures are not evidence of backend delivery.
- Context7 consulted React effect cleanup and Python Playwright interception docs. Superpowers, Impeccable, Anti-Slop Engineering (both versions), Shiro, ShapeUI and Review guidance applied. Spectrum S2 does not apply to the current project; no library migration. The read-only Unslop audit reports four repository-wide blocked findings (brain icon and missing harness documentation); no unrelated remediation. No new dependencies.

## Files

- ui/src/components/BroadcastPage.tsx
- ui/src/components/broadcast-studio.css
- ui/tests/broadcast-ui.test.mjs
- docs/qa/2026-12-07-broadcast-ui-audit.md

No global palette/font/sidebar changes, backend changes, commit or push. Existing unrelated working-tree changes preserved.
