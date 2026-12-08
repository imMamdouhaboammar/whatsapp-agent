# Authorization matrix

Operation | Unauthenticated | Service bearer only | Verified browser owner | Owner with revoked project ACL
--- | --- | --- | --- | ---
Host status (credential configured) | 401 | 401 | 200 if available | installation status only
Host setup | 401 | 401 | explicit confirmation, 201 or idempotent 200 | no project authority implied
Context | 401 once composed | 401 | 200 if identity still matches; otherwise 503 | context does not convey project access
Create project | 401 | 401 | 201, replay 200, conflict 409 | replay of revoked project 409
Catalog | denied | existing shared read guard; separate certification needed | own accessible projects | revoked record excluded
Digest | denied | existing shared read guard; separate certification needed | own accessible project | 404
Enrollment/consent/grants/activation/send | not certified | not certified | no new authority granted | no new authority granted

Evidence: production-host.test.ts uses a real temporary database and runtime. Extra body fields rejected, foreign Origin rejected. Project ACL revocation was injected directly in disposable SQL to verify read enforcement, not exposed as a finished revocation workflow. Browser session invalidated after restart. Multi-user identity, role changes, credential rotation and grant expiry in normal runtime are still unverified.

## Phase 2 update (2026-12-07)

Phase 2: pending enrollment and grant management require verified browser session and scoped transaction ACL. Evidence verification cannot be substituted by owner assertion. See 17.

## Phase 2.5 update

Owner session + scoped ACL for enrollment/challenge/grant APIs. Provider callback only for participant confirmation/revocation. Account/JID/identity version and durable receipt required, challenge single-use/15 min. Shadow-only policy/expected grant revision enforced; no instruction approval verifier, no live dispatch. See 24–25.
