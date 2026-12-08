# Failure and recovery testing

Verified: initial host unavailable without trusted configuration, restart required after setup, old cookie invalid after restart, persistent identity and project catalog, replayed creation does not create duplicates, conflicting request fails, revoked project fails closed, unexpected identity replacement/removal fails closed and no new owner fabricated. Browser confirmed refresh/restart and DB read. RED/GREEN results in 05.

Open: multi-worker concurrency, transaction fault injection, storage corruption recovery, model timeout, uncertain provider outcome, worker crash, outbox retry, permission revocation while sending, emergency stop, scheduler fairness and pagination under mutation. No execution authority enabled by this patch.

## Phase 2 update (2026-12-07)

Phase 2: restart persistence, duplicate conflict, stale binding, consent revocation and grant history fixture verified. Multi-worker/concurrent dispatch recovery remains pending. See 18.
