# Team Coordinator: functional, UI, UX and CRX re-audit

Date: 2026-12-07
Scope: /team, six sections, CEO executive dashboard and its REST routes, scoped project read paths, related test suites and tools. Preserve existing work, product palette, permissions, transport and real account data.

## Baseline and evidence

Local Chromium via Python Playwright on the Mac, read-only API guard. Six sections x 1440x900 / 390x844 / 320x700 x EN/AR = 36 baseline visits. The live executive settings endpoint returned HTTP 200; project context returned HTTP 503. The normal src/index.ts passes ceoSettings to createApiServer but does not supply the optional scoped project configuration (teamCoordinatorDigest, teamCoordinatorContext, project catalog, authoritative owner/grants, approval/mutation configs). This is not an empty project list or a frontend-only failure. Preserve the security boundary. No real data mutation or message send in browser QA. Baseline screenshots /tmp/wa-team-recheck-*.jpg are private and remain outside Git.

## Findings and remediation

| ID | Priority | Evidence | Remediation / state |
| --- | --- | --- | --- |
| TC-F01 | P1 | Schedule inputs silently discarded malformed values; the store sanitized/fell back to defaults. RED API test. | Reject invalid patch atomically at REST boundary; validate entire UI field before save. |
| TC-F02 | P1 | Roster accepted mixed letters and digits as phone number after normalization. RED API test. | Validate formatted international phone on UI and REST; 8–15 digits. |
| TC-F03 | P1 | Incorrect typed schedule fields and non-integer/out-of-range values could be ignored or rounded. | Strict typed/range validation (cadence 1–5 whole intervals 5–10080 minutes; digest 1–6 valid times; hours 0–23). |
| TC-F04 | P1 | DELETE unknown roster member returned 200 with ok:false; UI treated it as success. | Return 404, require ok:true and roster array on UI. |
| TC-F05 | P1 | Completed follow-up accepted snooze; invalid duration defaulted to 24. | Reject inactive thread and invalid hours; backend regression test. |
| TC-F06 | P1 | Closed conflict could be resolved again. | 409 for non-open conflict, real store regression. |
| TC-F07 | P1 | Direct mode, automatic follow-ups, clearing CEO number, roster removal, completion and conflict resolution lacked confirmation. | Explicit confirmation at action boundary; fixture tested accept/cancel except clearing the CEO number. |
| TC-F08 | P1 | Concurrent mutations relied only on asynchronous React state. | Synchronous ref lock, disabled controls. |
| TC-F09 | P1 | Saving execution mode reset unsaved phone/schedule form edits. | Merge confirmed patch without overwriting unrelated edits; actual browser fixture verified. |
| TC-F10 | P1 | HTTP 200 malformed settings payload could show fabricated default values/success. | Check required snapshot shape; require expected mutation response arrays/member/ok. Nested item schemas remain permissive; no claim of exhaustive malformed response validation. |
| TC-F11 | P2 | Snooze gave no visible confirmation or expiry time; complete/delete/resolve lacked positive feedback. | Visible success feedback and snoozed-until date, blocker reason; persisted states verified. |
| TC-F12 | P2 | Overview counts implied total records although backend limits follow-ups/conflicts to latest 20. | Label latest-20 scope explicitly; executive lists still bounded, no global total/pagination implemented. |
| TC-F13 | P2 | No executive manual refresh in overview. | Refresh with loading/error/retry; injected 503 and recovery verified. |
| TC-F14 | P2 | Removal action was an ambiguous × glyph. | Explicit Remove label and confirmation; accessible member-specific name. |
| TC-F15 | P2 | Short nav labels could wrap under constrained width; scoped project controls below target. | Single-line nav, hide decorative icons <=360px, 44px project buttons/selects, preserve wrapping for long user-defined decision text. Final matrix verified. |
| TC-F16 | P1 | Project Tasks/Reports exposed only first 20 rows and a notice, no navigation. Browser RED with 21 real synthetic tasks. | Existing cursor-based APIs connected to first/next page actions; browser GREEN verified 20→1→20 and report page 1→2→1. |
| TC-F17 | P2 | Task-detail failure had no retry or close while loading. | Retry details/Close actions; injected 503 and successful retry in scoped browser fixture. |
| TC-F18 | P2 | Digest counts could be mistaken for global project totals. | Explicit current-page count explanation. |

## Component and action coverage inventory

Statuses: E2E = real browser, actual REST/store against disposable fixture; API = focused real route/store tests; UI = rendered/layout check only; blocked = not wired or unavailable in live host; not certified = needs further case coverage. No fake project authority.

| Component / action | Evidence / coverage |
| --- | --- |
| TeamCoordinatorPage navigation: Overview, Tasks, Team, Decisions, Reports, Settings | 36 live read-only baseline and 36 final populated fixture viewport/locale combinations, active nav and label geometry. |
| Back to chats | E2E click, leaves Team route. |
| Executive overview four counts and Refresh | E2E count updates following mutations, 503 hides summary, Retry restores correct values. |
| Executive settings: CEO phone + Save Number | E2E invalid disables, valid persisted; clear-number confirmation added, not separately clicked. |
| Approval Mode / Direct Execute | E2E direct cancellation, confirmation, persistence and return to approval; no actual outbound send. |
| Auto-Initiate Follow-Up, cadence, digest times, quiet-hour start/end, Save Schedule | E2E invalid input, cancellation, persisted settings; API invalid patch coverage. Scheduler behavior has existing backend tests; live timing/WhatsApp not exercised. |
| Roster name/role/phone + Add Member | E2E invalid phone, 503 failure retains input, retry persists member. |
| Remove member | E2E cancellation + actual fixture deletion; API repeat delete 404. Removal is directory removal, not project consent revocation. |
| Active follow-up row, Snooze 24h, Done | E2E snooze timestamp persisted, completion confirmation cancel/accept, reports and overview reflect result; API stale state rejection. |
| Conflict resolution buttons | E2E A choice cancellation/acceptance, decision persisted; API prevents second resolution. B uses same handler but not separately clicked. |
| Reports completed follow-ups | E2E completed record appears. |
| Project access Retry | E2E 503 fail-closed state remains. |
| CoordinatorProjectPicker / scoped context | Real authenticated project fixture with 21 tasks; explicit selection, actual task/digest APIs. Existing tests cover invalid scope, catalog pagination, abort and refresh. Production context still 503. |
| TaskTable: All, Blocked, Overdue, Unknown | E2E All/Blocked and detail; other filters existing SSR/client coverage, not each clicked in this pass. Page-local filters; cursor navigation E2E. |
| TaskDetail: evidence, timeline, Close, Retry details | E2E actual task and timeline API, injected 503 retry. Pause optional callback not mounted; timeline pagination not implemented. |
| DigestView: counts + first/next page | E2E actual report projection; counts explicitly page-specific. |
| CoordinatorOverview | Existing SSR/client coverage, no separate full authenticated browser interaction pass. |
| CoordinatorDraftComposer / CoordinatorDraftPreview / CoordinatorDraftPilotPage | Existing draft client, SSR and isolated pilot backend tests pass. Normal host does not register objective draft proposal route; no real provider proposal or activation tested. |
| CoordinatorBrowserContext / CoordinatorScopedView | Existing scope/SSR/client tests pass; current main page has separate context loader; not independently mounted in browser pass. |
| DecisionQueue | Existing SSR and scoped approval API tests pass; not connected to main project decisions UI. No false approve/reject success or delivery claimed. |
| TeamSettings | Existing SSR/enrollment tests pass; not mounted in main Team route. Requires verified project enrollment/consent and mutation contracts. |
| ExecutiveRoomPanel / MemoryLibraryPanel / PlaybookLibraryPanel | Source inventory; not mounted in /team. Existing backend room/memory/playbook tests ran; no browser certification. |
| MCP tools | Existing mcp-full-control and mcp-server tests included; no exhaustive external MCP host/tool invocation coverage. |

## Verification and reproducible harness

- RED/GREEN: executive dashboard routes 2 tests, 32 assertions; invalid payload and stale record boundaries reproduced. UI validation 2 tests, initially failing; final 110 UI tests passed.
- Final bun run build exit 0; bun test:ui 110 pass / 0 fail. Backend typecheck passed. git diff --check passed.
- Focused command: bun test tests/team-coordinator tests/mcp-full-control.test.ts tests/mcp-server.test.ts → 296 pass, 0 fail, 2557 assertions, 60 files. This Bun selection also includes matching UI tests, so counts overlap with the UI suite and must not be added.
- Final executive browser 36 layout scenarios, zero horizontal document/page overflow, zero unlabelled visible fields, zero measured visible buttons/non-checkbox inputs/selects below 43px, all measured navigation labels one line without clipping. Baseline/final screenshots inspected at desktop and Arabic mobile. No full WCAG conformance claim.
- Browser state-changing actions ran against actual createApiServer and actual in-memory CeoExecutiveSettingsStore, not a mocked success response. Only deliberate error injection intercepted. Real project fixture uses actual authenticated context, repository and projections. No live account writes, outgoing messages, external models or provider calls.
- Persistent scripts (run from repo root): build UI first, then in separate terminal `bun scripts/qa/team-executive-fixture.ts` (or `--project`); pass printed loopback URL to `python3 scripts/qa/team-executive-browser.py http://127.0.0.1:<port>` or `python3 scripts/qa/team-project-browser.py http://127.0.0.1:<port>`. Both scripts check synthetic fixture marker; never point them at live port 3000. Python Playwright and Mac Chrome must already be installed. Stop fixture on completion. Logs /tmp/wa-team-executive-final.log and /tmp/wa-team-project-final.log, private screenshots /tmp/wa-team-fixture-*.jpg.
- Context7 React and Playwright docs consulted; Superpowers TDD/verification, Impeccable, Anti-Slop (both), Shiro, ShapeUI, Review, pstack blast-radius and verification approach, gstack QA/build used. Spectrum S2 audit inapplicable because @react-spectrum/s2 absent. No plugin installs or dependency changes.

## Remaining release blockers

1. Production project host wiring and authorization: /context returns 503; configure verified owner identity, authoritative project ACL, persisted database, candidate projects and explicitly enabled services. Do not reuse fixture credentials, fake a grant, or bypass auth.
2. Project approval queue, enrollment/revocation/modes, objective draft generation/activation, room binding/memory/playbooks are not fully integrated into the main route. Secure backend primitives and tests are not equivalent to an integrated user flow.
3. Executive thread/conflict listing still limited to 20 most recent each; scheduler scans bounded history (separate reliability review). Full executive pagination/total count and timeline pagination remain open.
4. Live WhatsApp send/approve/reject, real model generation, automatic scheduled follow-ups and digests, MCP external runtime, full adversarial concurrency, complete accessibility conformance and whole-repo suite not certified. This pass is not a 100% release sign-off.

## Changed paths

src/server/team-coordinator-executive-routes.ts; ui/src/components/team-coordinator/{CeoCommandPanel,TeamCoordinatorPage,DigestView}.tsx; ui/src/components/team-coordinator/team-coordinator.css; tests/team-coordinator/executive-dashboard-routes.test.ts; ui/tests/team-executive-validation.test.mjs; scripts/qa/team-executive-fixture.ts; scripts/qa/team-executive-browser.py; scripts/qa/team-project-browser.py; this audit. Existing unrelated working tree preserved; no commit or push.
