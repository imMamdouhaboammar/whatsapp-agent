# Phase 2 consent evidence contract

Status: Integration Verified at domain boundary; production evidence ingress Blocked.

ConsentEvidence includes receiptId, workspaceId, projectId, enrollmentId, contactId, jid, identityVersion, transportAccountId, decision, scope (project_coordination), method (participant_message), observedAt. ConsentAuthority is a trusted server-side dependency: exact verification callback, directory, authoritative policy and project ACL. It is not an owner HTTP payload.

The service checks scope, account, verified identity version, current project access, timestamp and receipt replay, then stores the proof in tc_contact_consent_evidence and writes membership using TeamPolicyStore in the same SQLite transaction. Verified decline does not grant membership. Verified revocation invalidates active membership. The contact ID is used as member ID in this adapter. A previously consumed receipt is rejected. No enrollment-only send authority; canInitiateOutbound always returns false. Pending cancellation remains possible without consent evidence.

Evidence tests use an explicit synthetic receipt verifier and disposable database, not WhatsApp consent. Bare consent was accepted before the fix and is now rejected. Unverified identity, wrong scope, wrong account, replay and revocation are covered. Production ingestion and participant confirmation UI, independent proof review, comprehensive reverification/re-enrollment and evidence retention policy remain unfinished. Historical status is not by itself proof of current execution authority.
