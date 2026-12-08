# Initial security audit

TC-PROD-001 (Critical): absent trusted composition and owner credential on live host; fail-closed context remains. See 01 for reproduction, expected/actual, root cause, implementation, tests and limitations.
TC-PROD-002 (High): stale installation identity; isolated SQL mutation reproduced context 200 before fix. After fix 503 on context/status and reprovision blocked; 2 tests/45 assertions passed. See 01.

Verified in implemented slice: no unauthenticated or bearer-only host mutations, strict shape, foreign origin rejection, project mismatch 404, revoked project no longer visible/readable, idempotency conflict, session invalidation on restart. Setup creates no project/grant automatically. No user secrets copied to worktree.

Not certified: broad IDOR audit, all legacy executive endpoints, alternate origins/proxy deployments, token rotation, brute force controls, multi-user authorization, concurrent transactions, activation/outbox failure and provider revocation race. Independent reviewer not completed; manual self-review is not independent certification.

## Phase 2 update (2026-12-07)

Phase 2: fixed bare consent acceptance and stale enrollment identity/account at grant issuance. Added scope, session, same-origin and CAS checks. Independent review and real ingress still pending.
