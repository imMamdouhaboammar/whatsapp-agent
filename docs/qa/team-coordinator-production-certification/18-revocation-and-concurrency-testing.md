# Phase 2 revocation and concurrency

Status: Partially Verified.

Verified through actual domain/API tests: pending cancellation, replayed evidence denied, membership revocation blocks new grant, stale identity/transport account denied at grant issue, stale grant revision and duplicate mutation conflict, expired grant conflict, grant revoke records a new revision, revoked grant cannot be revised via API. Existing approval/activation/delivery tests ran in targeted suite. Real disk database reopened in onboarding and production host tests; no outbound rows.

Revocation of consent does not physically delete historical grant/approval records. Existing policy must deny their future use based on current enrollment and grant state. No fake rollback of already delivered messages. Production pending-action invalidation, concurrent workers, cross-project multi-membership, recovery after dispatch race, full two-connection concurrency suite and account-switching end-to-end certification were not completed. Preserve fail-closed send verifier until these are verified.
