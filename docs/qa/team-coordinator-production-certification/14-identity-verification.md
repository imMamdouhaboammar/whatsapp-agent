# Phase 2 identity verification

Status: Partially Verified / real transport adapter Blocked.

The persistent host coordinator principal is distinct from owner, participant, and transport account identities. Host schema v2 adds tc_host_coordinator_identity and migrates an existing installation transactionally. A mismatching or orphaned identity fails closed. Boot tests cover restart, migration and changed identity.

ContactIdentityDirectory is reused, not duplicated. It normalizes verified aliases to a canonical direct phone JID; alias relationship verification requires trusted evidence. Names and similar numbers are not identity proof. Enrollment proof checks a verified canonical mapping, the identity revision and authority transport account. Grant issuance now revalidates the stored participant binding and verifies brand/account against the active authority; stale or changed binding fails.

Existing Baileys parsing and LID lookup do not supply the required authoritative account-bound consent receipt at the enrollment boundary. The normal Meta directory has no provider evidence verifier. Production must supply a trusted adapter that independently validates authenticated provider provenance, canonical alias relationships, evidence scope, account switching and conflicts; no fixture identity may be used. Current normal runtime leaves grant/consent capability unavailable. No provider messages or credential changes performed.
