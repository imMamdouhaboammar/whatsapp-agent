# Operational runbook (Phase 1 slice)

Do not deploy until review, baseline ownership and release gates are resolved. Preserve existing data and take verified backup of active fable_whatsapp.db before migration. New tables are versioned tc_host_*; existing coordinator repository schema is reused. This change does not migrate PostgreSQL.

When the reviewed code is installed, operator must configure the existing protected AGENT_DASHBOARD_TOKEN (at least 24 characters; keep secret and never commit). Restart via the existing supervisor, sign in on /team, explicitly choose Set up workspace, restart again because host routes bind boot identity, sign in again, create a project and confirm its persisted catalog entry. No project is silently created. Do not use direct SQL to provision or revoke live ownership. A stale/missing identity returns 503; stop and investigate storage restoration instead of creating a replacement identity. Browser sessions are deliberately invalidated on restart. If a creation response is uncertain, retry same requestId; UI preserves it while mounted, not across reload. Avoid creating a second project until catalog is checked.

Rollback: stop reviewed runtime, restore reviewed code and backed-up database as appropriate; assess any project records created after backup before restoring, do not delete tables blindly. No live rollout performed. Do not enable scheduler/WhatsApp effects until consent/grant and delivery verification are complete.

## Phase 2 update (2026-12-07)

Phase 2: do not enable provider authorization without trusted account-bound evidence and policy revision source; preserve default-deny delivery verifier. Provision/restart remains mandatory. See 19.

## Phase 2.5

Read 27-deployment-and-rollback.md before owner-controlled activation. Do not infer send permission from connected session, active enrollment or shadow grant.
