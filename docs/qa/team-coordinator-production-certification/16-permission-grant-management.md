# Phase 2 permission grant management

Status: Integration Verified for configured API; production composition and editor UI incomplete.

All paths use /api/team-coordinator/v1/grants:

- GET /status?projectId=: project-scoped capability discovery.
- GET ?projectId=&objectiveId=&after=: scoped current grants (20/page) and current policy revision.
- POST: issue or revise using grantId, expectedRevision, memberIds, permitted actions, purpose, mode, maxActions, start/expiry, policyRevision, approvedInstructionIds, projectId and objectiveId.
- POST /:id/revoke: scoped revision-checked revoke.
- GET /:id/history?projectId=&objectiveId=&after=: bounded revision history.

Authoritative TeamPolicyStore and tc_grants are reused. No grant store added. Browser session, exact project manage ACL and objective existence, same-connection authority, bounded JSON, same-origin checks, current policy revision and grant CAS are enforced. Instruction approval requires trusted verifier for nonempty references. Current verified enrollment/transport identity is checked on issuance. Revoked grant cannot be revived through the new route. Conflicting mutation returns 409; no silent replay. No idempotency receipt for grant mutations beyond revision conflict handling.

Grant-management-api.test.ts covers 22 assertions including status ACL, issuance, revision, invalid action, expiry, policy revision, unauthorized bearer, cross-origin, wrong project, revoke, revision history and zero outbox. Team tab now displays actual capability status with loading, denied, unavailable and error states, not simulated permissions. Owner create/revise/revoke/history UI and per-action eligibility inspector remain unimplemented. Normal runtime deliberately does not supply trusted grant configuration.
