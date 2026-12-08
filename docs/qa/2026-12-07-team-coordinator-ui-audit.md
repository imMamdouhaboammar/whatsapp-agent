# Team Coordinator: browser QA and remediation

Date: 2026-12-07
Route: <http://localhost:3000/team>
Scope: authenticated local cockpit UI only. No production writes, no real roster mutation, no execution-mode changes, no WhatsApp sends. Existing Warm Paper & Forest Slate tokens preserved.

## Baseline evidence

Chromium local browser, six tabs at 1440×900. Screenshots captured on the Mac at /tmp/wa-team-before-{0..5}.jpg (tab order Overview, Tasks, Team, Decisions, Reports, Settings). Screenshots stay outside git because real account information may be visible.
The executive API supplied actual roster/follow-up/conflict data. One completed follow-up was incorrectly counted under Active Team Follow-ups.
Read-only GET probes: /api/team-coordinator/v1/context and /api/team-coordinator/v1/projects each returned HTTP 503. No authenticated project scope was fabricated or authorization bypassed.

## Findings and remediation

| ID | Severity | Evidence / root cause | Change / status |
| --- | --- | --- | --- |
| TC-01 | High | Overview and Settings rendered identical CEO settings forms. | Executive panel is mounted once and renders section-specific content; overview uses real summary counts. Fixed. |
| TC-02 | High | Tasks used a permanently empty state array and no-op selection. | Active executive follow-ups shown; project task listing and detail/timeline reads wired to existing read client after explicit authorized project selection. Live project-path validation blocked by 503. |
| TC-03 | High | Team exposed enroll/revoke/mode callbacks that performed no work. | Team presents real executive roster with its existing endpoint; misleading project mutation controls replaced by explicit scope notice. Project enrollment/mode mutation integration remains blocked, not implemented. |
| TC-04 | High | DecisionQueue received an always-empty array. | Executive conflicts shown with existing resolution handler; project approval queue explicitly marked unavailable/unconnected. Project approval list integration remains open. |
| TC-05 | High | DigestView received null unconditionally. | Completed executive follow-ups shown; project digest read wired behind verified selection. Live project-path validation blocked. |
| TC-06 | High | Overview asked user to select a project without a picker. | Verify context, show existing authorized picker, require explicit selection; distinguish denied and unavailable and offer retry. Catalog blocked by HTTP 503. |
| TC-07 | High | Completed record counted in Active Team Follow-ups. | Split active and completed records by status. Fixed. |
| TC-08 | Medium | Follow-up list sliced to first eight silently. | Remove silent truncation. Fixed. |
| TC-09 | High | Delete, snooze/complete and conflict resolution silently ignored unsuccessful HTTP responses. | Show errors, clear stale notices, disable conflicting controls while a mutation is in flight. Code and build verified; no live mutations executed. |
| TC-10 | Medium | Nested side navigation and dense horizontal settings forms. | Horizontal section navigation, task-oriented content, dedicated schedule heading and responsive field grid. Fixed. |
| TC-11 | Medium | Roster inputs relied on placeholders; quiet-hour fields lacked independent names. | Visible labels and accessible names for roster and quiet-hour controls. Fixed. |
| TC-12 | Medium | Hardcoded emerald/amber/red styles diverged from product theme. | Reuse existing product semantic colors, locally scoped CSS, no global token changes. Fixed. |
| TC-13 | High | On initial responsive redesign, settings nav shrank to 1px at 390px with long content. | Prevent flex shrinking; six tabs in a responsive two-row grid at mobile widths. Verified: desktop nav height 45px, mobile nav height 89px; each tab >=44px. |
| TC-14 | Medium | Executive GET repeated on locale change, replacing form state. | Remove translation callback from fetch dependencies; translate load error at render time. Fixed. |
| TC-15 | High | Empty states conflated no data with no access or disabled services. | Distinct loading, unavailable, denied and retry UI; actual empty states for executive records only. Fixed. |

## Verification

- RED: focused workflow SSR test failed against original overview (duplicated settings/enrollment UI).
- GREEN: production build exit 0; bun test:ui 96 passed, 0 failed; git diff --check clean.
- Before final mobile fix: traversed six tabs at 1440×900 and 390×844; no page horizontal overflow; all inputs had labels or aria-labels. Browser computed the collapsed navigation at 1px; this drove the final responsive fix.
- Final browser pass: 36 combinations (six tabs, 1440×900 / 390×844 / 320×700, English LTR / Arabic RTL). All active labels correct, no page or main horizontal overflow, every tab at least 44px high, zero unlabelled inputs. Final screenshots: /tmp/wa-team-final-{1440,390,320}-{en,ar}.jpg.
- After screenshots on Mac: /tmp/wa-team-after-1440-{0..5}.jpg and /tmp/wa-team-after-390-{0..5}.jpg. Screenshots reviewed for overview and settings, desktop and mobile.
- No mutation calls deliberately submitted against real data. No claim of complete end-to-end project workflow validation.

## Remaining blockers

The project context endpoint returns TEAM_CONTEXT_UNAVAILABLE (HTTP 503) when the server does not supply valid scoped owner configuration. The projects endpoint also returned 503. Server wiring in src/server/api.ts is conditional on an authenticated dashboard token, shared coordinator scope and individual feature dependencies. Do not weaken these gates. Enable and verify the appropriate host configuration with authorized scope separately; project enrollment/mode mutations and approval queue need proper contracts and live verification. Project task/digest pages currently identify first-page-only results when additional cursors exist; pagination is follow-up work. Backend tests and real mutation behavior were not verified in this UI audit.

## Files

- ui/src/components/team-coordinator/TeamCoordinatorPage.tsx
- ui/src/components/team-coordinator/CeoCommandPanel.tsx
- ui/src/components/team-coordinator/TaskTable.tsx
- ui/src/components/team-coordinator/TaskDetail.tsx
- ui/src/components/team-coordinator/team-coordinator.css
- ui/tests/team-coordinator-workflow.test.mjs

Existing unrelated working-tree changes were preserved. No commit, push or backend changes performed.
