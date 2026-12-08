# CRM Hub: browser QA and remediation

Date: 2026-12-07
Route: <http://localhost:3000/crm>
Scope: existing CRM cockpit, four tabs; English LTR and Arabic RTL; preserve Warm Paper & Forest Slate and API contracts.

## Baseline and design brief

The CRM is an operational surface for contact search and stages, reusable replies, automation rules, and integrations. Preserve each workflow and existing API endpoints. Put the task and its controls before summary numbers; use the shared product tokens, consistent typography, visible labels, keyboard-accessible navigation, and responsive layout. Distinguish loading, failure and empty results. Do not alter live customer data or integration credentials while testing.

Baseline: Chromium on the Mac at 1440×900 and 390×844; all four tabs visited. The live service returned four contacts and zero quick replies, automations, API keys and webhooks at the time of the audit. Unlabelled fields: Contacts 7, Quick Replies 3, Automations 5, API & Webhooks 2 (17 total). Tab controls were 40px and the back button 33px. Baseline screenshots: /tmp/wa-crm-before-{1440,390}-{0..3}.jpg. Screenshots are private local evidence and must not be committed because they can contain contact data.

## Findings

All references to original code refer to the pre-edit CrmHubPage.tsx unless otherwise stated.

| ID | Priority | Evidence / root cause | Remediation / verification |
| --- | --- | --- | --- |
| CRM-01 | P1 | All seven GET endpoints were coupled in fetchSnapshot/Promise.all. A failed integration could suppress contacts and unrelated data. | Independent per-resource read state, enabled per active tab. Browser-injected webhook 503 confirmed API key list and contacts remain available. Retry UI shown. |
| CRM-02 | P1 | Search/stage/tag changes refetched all seven endpoints on each input update. | Debounced search and contact-only query dependencies; browser observed one /api/crm/contacts request for a search change. |
| CRM-03 | P1 | Initial loading rendered no matching contacts / empty lists before the response. | Explicit loading, empty and failure states; initial SSR regression test passed. |
| CRM-04 | P1 | Concurrent refresh/mutation and filter changes could publish stale results through the old loadAll path. | One read effect with stale-response cleanup, revision-keyed refresh and guarded mutation execution. No out-of-order end-to-end stress test was run. |
| CRM-05 | P1 | Delete/revoke/toggle/test promise chains lacked consistent rejection handling. | Shared guarded action wrapper, visible errors and disabled controls during action; no live destructive operations executed. |
| CRM-06 | P1 | CSV import prefilled a plausible sample contact, permitting accidental writes. | Empty textarea with header-only placeholder; browser verified blank and disabled submission. Cancel closes and clears input. |
| CRM-07 | P2 | Export CSV appeared next to filters despite the server exporting all dossiers (src/crm/crm-routes.ts export endpoint). | Explicit Export all label; retain existing endpoint. No export file downloaded during QA. |
| CRM-08 | P1 | Invalid set_stage action value silently fell back to lead. | Stage selection from supported values, invalid values rejected by buildAutomationAction. RED/GREEN regression test confirms typo returns null. |
| CRM-09 | P1 | Empty form submissions silently did nothing; required scope/event selection not enforced consistently in UI. | Required fields and disabled incomplete submit actions; browser checked quick reply, automation, API key and webhook initial states. |
| CRM-10 | P1 | Automation test input appeared even with no rules; shared result did not identify the tested rule. | Test input only when rules exist; per-rule result association; disabled test for blank input. No live rules available for dry-run execution. |
| CRM-11 | P1 | Deletion, revocation and potentially sending automation/webhook actions had no explicit confirmation. | Confirmation before delete/revoke, active send-text rule creation and external webhook test. Real confirmations with mutations not executed. |
| CRM-12 | P1 | One-time credentials were rendered as plaintext in the UI; a new credential could replace the previous unsaved one. | Masked display and explicit clipboard copy/dismiss; prevent creation of replacement credential until dismissed. No actual key/secret minted. |
| CRM-13 | P1 | 17 controls lacked labels on the baseline browser pass. | Visible field labels and accessible names, grouped checkbox permissions/events. Zero unlabelled controls in 24 final layout scenarios. |
| CRM-14 | P1 | Tab role buttons lacked linked panels and standard arrow-key navigation. | Existing Radix Tabs wrapper reused, controlled value and explicit direction; actual pointer and ArrowRight keyboard tested. |
| CRM-15 | P2 | Hardcoded white/blue-gray/green colors and settings-specific styles diverged from product theme. | Local crm-hub.css consumes existing product semantic tokens. No global token or font edits. |
| CRM-16 | P2 | Repeated global summary cards consume space in every tab; 11–12px forms and weak headings obscure tasks. | Contextual counts, section headings, coherent forms, 14px body and controls, clear primary actions. |
| CRM-17 | P2 | Mobile controls smaller than 44px; mixed field widths and checkbox lists cramped. | 44px minimum controls, two-column mobile tab grid, stacked forms/contact rows, responsive permission grids. |
| CRM-18 | P2 | Contact rows lacked aligned column headings and repeated per-contact stage labels; Arabic names could align differently within an LTR list. | Contact/Tags/Stage column layout, logical alignment, accessible per-contact stage name, desktop label deduplication. |
| CRM-19 | P2 | Tag addition required Enter, with no clear visible submission control. | Named input and explicit Add button; no live tag added. |
| CRM-20 | P2 | Existing unclassified stage could be represented ambiguously; changing action type retained unrelated value. | Explicit Unclassified placeholder; clear action value on action type change, require valid stage. |

## Verification

- RED: new SSR and automation-action tests failed before implementation (2/2).
- GREEN: both new regression tests passed, then complete UI test suite: 98 passed, 0 failed; production build passed.
- Live browser matrix: four tabs × 1440×900, 390×844, 320×700 × EN/AR = 24 scenarios. Correct active tab, linked panel, zero document/CRM horizontal overflow, zero unlabelled inputs, zero short measured controls (buttons, links, non-checkbox inputs, selects; checkbox labels have 44px hit area). All four tabs rendered without load errors.
- Read-only live interactions: search no-match (0 results), clear (4), Customer stage filter (1); search requested only contacts endpoint; empty import form blocked submit; incomplete reply/automation/key/webhook submit disabled; stage action select has six allowed stages plus placeholder; ArrowRight activated Quick Replies.
- Error injection: intercept only webhook GET in the browser, return synthetic HTTP 503, confirm localized error and Retry, API key list stays visible; contacts still show 4 rows. Restore original fetch and re-enter tab; two integration lists load with zero alerts. No backend request or configuration changed by injection.
- Private screenshots: /tmp/wa-crm-after-{1440,390}-{en,ar}-{0..3}.jpg. Reviewed desktop Contacts and Automations and Arabic mobile integrations, then applied local row alignment/label refinements.
- Actual records were read only; no contacts edited, no real imports, sends, replies, automation changes, API credentials minted/revoked, or webhook events dispatched. Live populated-list mutation paths, clipboard write, destructive dialogs and full WCAG conformance are not certified by this pass.
- Existing global Unslop preflight returned blocked (235 errors / 56 warnings across the repository) and automatically repaired one documentation item; no source patches applied. This is not a clean repository-wide audit. The existing DESIGN.md was already modified before the run. The preflight-generated docs/report are not CRM changes.
- Spectrum S2 is not a dependency in ui/package.json, so a Spectrum implementation audit is inapplicable; accessibility rules were used without installing or migrating libraries. Context7 references: React official docs on effect cleanup and Radix Primitives Tabs API. Impeccable launcher not present, so design context read from repo directly.

## Changed CRM files

- ui/src/components/CrmHubPage.tsx
- ui/src/components/layout/crm-hub.css
- ui/tests/crm-hub-ssr.test.mjs
- docs/qa/2026-12-07-crm-ui-audit.md

No API contract changes, backend changes, new packages, commits or pushes. Existing unrelated working-tree changes preserved.
