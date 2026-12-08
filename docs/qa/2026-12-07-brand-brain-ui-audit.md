# Brand Brain / Customization: browser QA and remediation

Date: 2026-12-07
Route: <http://localhost:3000/brand-brain>
Scope: three existing tabs, English LTR and Arabic RTL. Preserve product tokens, owner authorization, atomic snapshot contract, source history and existing API endpoints.

## Baseline

Local Chromium: Knowledge sources, Integrations and Search & simulation at 1440×900, 390×844 and 320×700. Live snapshot contained zero sources, no registered tools and no configured inventory connector. No horizontal overflow or unlabelled inputs in the baseline. At 320px the tab bar grew to 118px due to wrapping; desktop navigation was 54px. Screenshots: /tmp/wa-bb-before-{1440,390,320}-{0..2}.jpg.

## Findings and implementation

| ID | Priority | Evidence and root cause | Remediation |
| --- | --- | --- | --- |
| BB-01 | P2 | BrandWorkspace rendered a separate workspace card for a constant scope. | Compact workspace metadata and refresh control. |
| BB-02 | P2 | pages-saas.css overrode bb-panel, bb-source, bb-editor, bb-nav and controls in brand-brain.css. | Remove only Brand Brain selectors from shared overrides; local stylesheet owns these components. |
| BB-03 | P2 | Screenshots showed an outer panel surrounding additional panels and a large dashed empty state. | Flat page sections, bordered functional forms and compact empty state. |
| BB-04 | P2 | Mobile tab height 118px at 320px. | Three equal-width responsive tabs; final height 59px EN / 45px AR. |
| BB-05 | P1 | Original buttons used aria-pressed, without associated tab panels or arrow navigation. | Existing Radix Tabs wrapper with controlled value and direction. Panel linkage verified. |
| BB-06 | P2 | Find a source input visible in empty library. | Only render filter when sources exist. SSR and browser verified. |
| BB-07 | P2 | No matching sources offered no direct reset. | Add Clear search action. Populated state not live-tested. |
| BB-08 | P2 | Opening source editor left focus on trigger. | Focus source name or replacement textarea; return focus on cancel. Opening verified; cancel focus not reverified after browser timeout. |
| BB-09 | P1 | 1MB UTF-8 byte validation only executed during submit. | Display byte-based usage; disable submit and mark invalid when limit exceeded. Browser verified with multi-byte Arabic input. |
| BB-10 | P1 | Save could update an existing source with same name and type without explicit confirmation. | Confirmation for duplicate source name/type. No real source overwritten. |
| BB-11 | P1 | Retirement action remained available while editing another source; confirmation could persist across tabs. | Disable retirement during edit and reset confirmation on tab switch. No real retire call. |
| BB-12 | P2 | Not configured used same green status as configured. | Neutral inactive state and green configured state. |
| BB-13 | P1 | Clarification and waiting_provider used same green style as answered. | Distinct warning states for clarification, waiting_provider and insufficient evidence; positive states use mint tokens. Response rendering fixture not completed. |
| BB-14 | P2 | Search and simulation lacked operation-specific pending feedback. | Explicit Searching/Testing label and status feedback. |
| BB-15 | P1 | Failed refresh marked snapshot stale but left old evidence/results visible. | Invalidate retrieval and resolution on failure and retain stale gating. Failure injection not completed. |
| BB-16 | P1 | Successful write followed by failed refresh was reported as generic action failure. | Preserve write success and report refresh failure separately. No real mutations executed. |
| BB-17 | P1 | Connect button enabled for nonempty but malformed sheet ID or GID. | Validate trimmed values against existing provider contract before enabling and submitting. Browser retest interrupted. |

## Verification

- Production build: completed successfully, exit 0.
- Focused Brand Brain regression suite: 4 passed, 0 failed. Existing atomic snapshot and response-contract tests retained; new empty-state/tab-panel SSR test passed. Test initially failed before implementation; later full-suite run exposed a closed Vite module-runner in the new test, corrected by reusing the already-loaded module at file scope.
- Full UI suite after test correction: 99 passed, 0 failed, exit 0.
- Browser layout matrix: 3 tabs × 3 widths (1440, 390, 320) × 2 languages = 18 combinations. Correct selection and linked panel in every case; zero horizontal overflow, unlabelled controls or measured controls below 43px (tabs 44–58px). Real CDP pointer events used.
- Browser source editor: open focuses INPUT, all four controls labelled, blank submit disabled; valid small content enables submit; Arabic text exceeding 1MiB disables submit and sets aria-invalid=true. Browser harness subsequently timed out on Runtime.evaluate; a second navigation attempt also timed out. Cancel, keyboard interaction, Google Sheets form interaction, simulated API failure/recovery and test result fixtures were not completed. No claim of successful live write or external call.
- After screenshots captured: /tmp/wa-bb-after-{1440,390}-{en,ar}-{0..2}.jpg. Desktop sources and Arabic mobile integration screenshots inspected. Screenshots remain local, outside Git.
- git diff --check passed.
- Read-only Unslop preflight audit exit 0 but reports readiness blocked with 4 repository-level findings (no-brain-icons and three missing harness recommendations). This is not a clean repo-wide audit. No automatic documentation repair applied.
- React and Radix documentation consulted via Context7. Spectrum S2 is not a dependency, so no Spectrum migration or literal S2 audit. Impeccable local launcher not found; existing DESIGN.md and prior product context used.

## Changed files

- ui/src/components/BrandBrainPage.tsx
- ui/src/brand-brain.css
- ui/src/components/layout/pages-saas.css (remove only overlapping Brand Brain selectors)
- ui/tests/brand-brain-ssr.test.mjs
- docs/qa/2026-12-07-brand-brain-ui-audit.md

No backend changes, authorization bypass, new dependencies, WhatsApp sends, source saves/retirements, connector configuration, or real provider simulations. Existing working tree preserved; no commit or push. Populated library and external connector behavior require authorized fixture/live integration QA before complete functional sign-off.
