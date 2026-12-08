# Phase 2 authorization enforcement matrix

Boundary | Current enforcement | Classification
--- | --- | ---
Owner session and host context | Cookie-backed session; host identity and scope recheck | Integration Verified
Pending enrollment REST | Cookie session, same-origin, bounded JSON, transaction ACL | Integration Verified
Consent/membership | Exact evidence verifier, current alias/account, same DB transaction and policy store | Integration Verified (synthetic provider boundary)
Grant REST | Browser session, scoped ACL, objective, policy revision, CAS, verified identity/account | Integration Verified (configured fixture)
Approval | Existing TeamPolicyStore / approval tests revalidate grant and enrollment | Partially Verified
Objective activation | Existing domain contract and targeted activation tests; new production composition absent | Partially Verified
Scheduler | Production worker not connected in this phase | Blocked
Outbox/dispatch | Existing SendIntentService denies without verifyTeamDelivery; existing policy denies Baileys outreach | Partially Verified; do not enable dispatch
MCP | Targeted existing MCP suites; no new full invocation inventory or participant authorization integration | Partially Verified
WhatsApp | Disconnected fixtures only; no trusted account-bound consent adapter | Blocked

UI is advisory. Capability available does not mean participant consent, grant, approval or execution eligibility. No real objective activation, autonomous scheduling, or sending was enabled. Need end-to-end authorization revalidation across all live execution boundaries before release.
