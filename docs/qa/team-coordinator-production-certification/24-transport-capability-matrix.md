# 24. Transport capability matrix

Action | Status in Team Coordinator | Enforcement
--- | --- | ---
Inbound direct participant identity | Integration Verified (synthetic socket) | authenticated live notify, mapped JID, account receipt
Participant confirmation / revocation | Integration Verified (synthetic socket) | exact explicit commands and receipt
Owner dashboard commands | Integration Verified | authenticated owner/project ACL; not WhatsApp owner freeform commands
Ordinary inbound replies | existing general app path; outside certification | reserved consent commands intercepted
Team reply to existing conversation | blocked for Baileys live delivery | TeamPolicy transportEligible requires meta-cloud and release/opt-in/escalation/window or template
Proactive follow-up / scheduled outreach | blocked | no production coordinator scheduler or delivery verifier enabled
Group messaging | blocked for consent/team effects | direct identity only; group membership is not consent
Meta Cloud API template | blocked in this composition | no trusted provider adapter or delivery verifier configured
Approval-required execution | blocked | exact current approval, policy, task and verified delivery required
Shadow grant create/revise | Integration Verified | explicit shadow policy, objective and current consent

Connected session does not authorize sending. src/agent/team-coordinator/policy.ts, delivery.ts and src/domain/send-intent-service.ts retain fail-closed gate. Generic legacy CEO/autopilot paths are outside this authorization certification; do not treat them as approved coordinator execution.
