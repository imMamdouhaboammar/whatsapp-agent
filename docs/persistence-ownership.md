# Persistence ownership (WA-009)

One authoritative store per domain. Configuration can never silently switch ownership.

| Domain | Authoritative store | Optional mirror |
| --- | --- | --- |
| Chats, messages, drafts | SQLite via `MemoryStore` | none |
| Send ledger (`send_intents`, `send_attempts`, `send_intent_events`) | SQLite via `MemoryStore` | none — Postgres cutover rejected until S01 migration lands |
| Inbound job ledger, follow-ups, capabilities | SQLite | none |
| Learning memory (`workbook.md`, `notebook.md`) | Local SQLite-mirrored files (`DualMemoryManager`) | Postgres `learning_state`, explicitly enabled |

## Rules

1. `DATASTORE=postgres` (full runtime cutover) throws at startup; the only supported
   runtime datastore is SQLite (`resolveRuntimeDatastore`).
2. The Postgres learning mirror activates only when `DATABASE_URL` is present AND
   `LEARNING_REMOTE_MIRROR` is not `0`/`false`/`off` (`resolveLearningMirror`).
   `DATABASE_TRANSACTION_URL` alone never activates it.
3. The mirror is never authoritative: local revisions are monotonic, remote writes are
   serialized, a stale remote never overwrites newer local state, and failures are
   observable via `DualMemoryManager.getPersistenceHealth()` and the agent's
   `learningMirror` status (`enabled`, `reason`, `degraded?`).
4. A mirror construction failure degrades loudly (warn + `learningMirror.degraded`);
   startup continues on the authoritative SQLite store.
5. Cutover path: when the S01 async migration lands, ownership moves per domain with a
   documented migration + rollback, never by environment side effect.

## Schema versions

Every runtime SQLite store records its schema in a `schema_migrations` table inside the file it
writes to, under its own store name: for example `memory.core`, `memory.send_ledger` and `crm` in
the main database, `executive` in `executive-ceo.sqlite` and `agent.connectors` in
`agent-connectors.sqlite`. The Team Coordinator's modules record theirs the same way
(`team_coordinator.scheduler`, `team_coordinator.playbooks`, `team_coordinator.host.participants` and
so on). The Team Coordinator itself, its host and four of its modules (approval, activation, dependency,
policy) keep the version tables they had before the shared runner (`tc_schema_migrations`,
`tc_host_migrations`, `tc_*_schema`), and `db status` reads those too.
`runMigrations` in `src/persistence/sqlite/migrations.ts` applies them at startup:

- Migration 1 is each store's baseline. It recreates the schema that releases up to 1.9 built and
  adds any column an older release lacked, so it upgrades any existing data directory.
- Each later change is a new numbered migration. It runs once, inside a transaction with its
  version record, so a failure rolls back and stops startup.
- A data directory written by a newer release is refused with a message to update the app.
- After moving back to a 1.9 release, that release's PostgreSQL importer does not know the
  `schema_migrations` table; drop it before running that importer.

`tests/upgrade-from-v1.7.0.test.ts` rebuilds a data directory written by release 1.7.0
(`tests/fixtures/data-v1.7.0`), starts this release on it and checks that every file records its
versions and keeps its rows. That directory has no Team Coordinator file, since 1.7.0 writes one only
once the Team Coordinator is set up.

`bun run cli db status` reads every data file in the data directory without changing it and
prints each store's schema version, or says that a file records none.
