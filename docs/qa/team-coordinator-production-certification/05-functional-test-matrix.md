# Functional test matrix

Executed on isolated Mac worktree, Bun 1.4.5. Commands and exit codes:

- Baseline: bun test tests/team-coordinator tests/mcp-full-control.test.ts tests/mcp-server.test.ts — 302 pass, 0 fail, 2606 assertions, 61 files, exit 0.
- Baseline: cd ui && bun run test:ui — 111 pass, exit 0; build and backend typecheck exit 0.
- TDD: bun test tests/team-coordinator/production-host.test.ts — initial 1 failure (host missing); green 1 pass, 38 assertions; identity fence red 1 fail and green 2 pass, 45 assertions, exit 0.
- UI TDD: cd ui && bun test tests/team-coordinator-project-picker.test.mjs — red 5 pass/2 fail; green 7 pass, exit 0. A separate initial full-suite run caught Vite runner teardown in the new test; imported the module during existing setup, reran full suite successfully.
- Final: bun run typecheck:backend — exit 0.
- Final: cd ui && bun run build — exit 0.
- Final: bun test tests/team-coordinator tests/mcp-full-control.test.ts tests/mcp-server.test.ts — 306 pass, 0 fail, 2651 assertions, 62 files, 7.65 s, exit 0.
- Final: cd ui && bun run test:ui — 113 pass, 0 fail, 29.29 s, exit 0.
- git diff --check — exit 0.

Counts may overlap across backend and UI runners; do not sum as unique tests. Full repository-wide bun test was not executed. Host coverage: unconfigured, unauthorized, browser session, bearer denial, CSRF, malformed body, idempotency, conflicting replay, project isolation, SQL persistence, revocation and restart, no outbox effects. Provider and exhaustive adversarial tests remain open.

Evidence logs on Mac: /tmp/wa-tc-cert-{baseline,final}-{backend,ui,typecheck,build}.log; /tmp/wa-tc-cert-{host-red,host-green,identity-red,identity-green,ui-red,ui-green,host-browser}.log.

## Phase 2 update (2026-12-07)

Phase 2: targeted backend 312 pass, 2721 assertions, UI 114 pass, typecheck/build exit 0. See 19 and retained red/green logs.
