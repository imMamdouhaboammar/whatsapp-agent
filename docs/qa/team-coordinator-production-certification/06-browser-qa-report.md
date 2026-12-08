# Browser QA report

Real installed Google Chrome, Python Playwright and Chrome DevTools Protocol. Actual createFableWhatsAppAgent runtime, temporary SQLite, CORE_MINIMAL, autoConnect:false. Ephemeral loopback server, fixture token only. Mutation allowlist for login, setup and creation; no external messages.

Reproduction: `bun scripts/qa/team-production-host-fixture.ts`; `python3 scripts/qa/team-production-host-browser.py http://127.0.0.1:<fixture-port>`. Observed run port 49594; exit 0. Fixture shut down after verification.

BROWSER_SETUP_CREATE_REFRESH_RESTART_DB_PASS: login via form, explicit workspace setup, restart and new login, create QA project via form, catalog selection, refresh persistence, second restart and login, DB verification of exactly one project and owner grant, outbox count zero. HOST_FORM_RESPONSIVE_CASES=12: visible input and no host-panel horizontal overflow for 1920/1440/1024/768/390/320 pixels, English and Arabic. CDP_METRICS=36; PAGE_ERRORS=[] (uncaught page exceptions only). No claim of zero network or console warnings. Evidence: /tmp/wa-tc-cert-host-browser.log.

No exhaustive all-tab, keyboard, contrast, focus or touch target certification. These 12 checks are host form only. Existing UI baseline 111 tests; final 113. Global design tokens preserved. Spectrum S2 not installed; no framework migration. Live port 3000 was not mutated or browser-certified.

## Phase 2 update (2026-12-07)

Phase 2: real Chrome pending enrollment workflow passed, 12 responsive cases, zero page errors, zero outbox. Full verified consent/grant UI flow not run. See 19.
