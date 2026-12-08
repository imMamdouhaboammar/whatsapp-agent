# Runtime architecture audit

Date: 2026-12-07. Baseline: main 4a0e88b plus existing local modifications, preserved in a separate worktree. Findings below concern the isolated implementation; no deployment to port 3000 was made.

## TC-PROD-001 — Critical: missing production composition

Component: src/index.ts, src/server/api.ts, context routes. Reproduce: GET <http://localhost:3000/api/team-coordinator/v1/context>. Actual: 503 TEAM_CONTEXT_UNAVAILABLE; GET /api/auth/status returned required:false, authenticated:true. Expected: explicit owner setup, authenticated scoped reads after provisioning. Root cause: production startup lacked trusted Team Coordinator host mapping; open dashboard mode is not verified ownership. Implementation: ProductionTeamCoordinatorHost, explicit cookie-protected provisioning, persisted installation/owner/workspace, existing repository project creation and separate owner ACL. Existing session and read services reused. Tests: production-host.test.ts red 1 failure (missing host status), green. Browser verifies owner login, setup, restart, project creation, persistent record and access. Limitations: live owner credential not configured; no deployment, multi-owner lifecycle or participant grants. Status: Integration Verified for implemented slice.

## TC-PROD-002 — High: stale installation identity

Component: production-host.ts and context routes. Reproduce in disposable SQLite: replace installation_id while host runs, then GET context; remove identity and retry setup. Expected: fail closed, no new identity. Actual before fix: context 200 after replacement. Root cause: startup snapshot not revalidated. Fix: boot installation ID fence, context readiness callback, reject reprovisioning after identity loss. Regression: production-host.test.ts, red 1 failed, green 2 passed / 45 assertions. Limitations: external database tampering across a full server restart is not independently prevented by this change. Status: Integration Verified.

## Open composition boundaries

Phase 1 mounts context, catalog, digest/task reads and metadata only. Enrollment, approval, draft, mutation, libraries and live transport authority need explicit production composition. Existing implementations must be reused. Legacy executive settings routes have separate access semantics and were not redesigned. PRODUCT.md describes PostgreSQL production persistence; this slice uses the active runtime SQLite file, and does not certify PostgreSQL parity or migration.

## Phase 2 update (2026-12-07)

Phase 2: host schema v2 adds persistent coordinator principal and integrity check. Pending enrollment composition connected; trusted transport/consent/grant configuration absent. See 13–19.
