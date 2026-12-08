# Phase 2 participant lifecycle

Status: Integration Verified for pending request management and evidence-gated domain transitions; provider lifecycle Blocked.

| Stage | UI / API | Authoritative service / storage | Verification |
| --- | --- | --- | --- |
| Pending request | Team / EnrollmentRequests; GET and POST /api/team-coordinator/v1/enrollment-requests | ContactOnboardingService; tc_contact_enrollments | Real production-host composition and browser; persisted across restart |
| Cancel pending | POST /enrollment-requests/:id/cancel | ContactOnboardingService; same record becomes revoked | Browser confirmation, database read, zero membership/grant/outbox |
| Identity | No owner assertion control | ContactIdentityDirectory; provider-bound alias evidence | Domain fixture only; actual provider adapter missing |
| Consent and membership | No public consent mutation | ContactOnboardingService.recordConsent; tc_contact_consent_evidence and TeamPolicyStore / tc_enrollments | Exact synthetic verifier, real SQLite, decline/revocation domain boundary |
| Grant | Team / ProjectGrantAvailability; configured owner API | TeamPolicyStore / tc_grants | API create/revise/revoke/history fixture; editing UI not implemented |
| Execution | No dispatch enabled by this phase | Existing TeamPolicy and SendIntentService | Existing targeted negative tests; production worker integration pending |

Production pending enrollment requires verified browser session, project read and manage authorization checked inside transaction, bounded JSON and same-origin mutation. The runtime does not instantiate a consent verifier. Contact, roster row, pending request, verified participant, membership and active grant are distinct. No invite is sent. Duplicate requests return conflict; UI preserves inputs. An enrolled status cannot be set by an owner checkbox. A synthetic consent receipt can create membership through the existing policy store, but onboarding alone never authorizes outbound activity. Cancellation of a pending request is not participant revocation of verified consent. Re-enrollment, account switching, and owner-driven revocation recovery need further explicit policy and integration.
