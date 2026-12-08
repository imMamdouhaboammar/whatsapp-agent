# API contract matrix

All paths relative to /api/team-coordinator/v1. New host responses are no-store. Mutations accept JSON only, bounded to 2048 bytes.

Endpoint | Request | Confirmed response | Failure states
--- | --- | --- | ---
GET /host/status | browser session (except unconfigured status) | state: authentication_required / setup_required / restart_required / ready | 401,503
POST /host/setup | exactly {confirm:true} | 201 created, 200 replay; state | 400,401,403,503
POST /host/projects | exactly {name,requestId} | 201 created or 200 replay; {id,name} | 400,401,403,409,503
GET /context | no query; browser session | {workspaceId,sessionEpoch} | 400,401,503
GET /projects | existing bounded cursor contract | {projects:[{id,name}],nextCursor}; legacy fixture shape {id} retained | deny invalid/revoked scope
GET /digest?projectId=... | existing scoped contract | actual owner-scoped report | 404 unknown/revoked
GET /tasks, /tasks/:taskId, /tasks/:taskId/timeline, /objectives, /capabilities | existing read contracts | mounted with ACL | independent exhaustive runtime verification pending

Uncomposed in normal startup: approval preview/decide, enrollment requests, member operations, draft propose, mutation/activation, libraries, emergency stop. Existing executive settings routes are separate. Inventory is initial, not proof of full API coverage.

## Phase 2 update (2026-12-07)

Phase 2: pending enrollment host connection; grant status/list/create-or-revise/revoke/history contracts added. Configured API fixture only; see 16.
