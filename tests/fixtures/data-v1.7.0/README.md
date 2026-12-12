# Data directory from release 1.7.0 (#248)

Each `.sql` file rebuilds one SQLite file that release 1.7.0 wrote when it started with an empty data
directory and `autoConnect: false`, then received one synthetic inbound message. All data is
synthetic. `tests/upgrade-from-v1.7.0.test.ts` rebuilds the files and starts the current release on them.

Release 1.7.0 writes no Team Coordinator or contact-identity file until the Team Coordinator is set
up, so this fixture does not cover those files; `tests/tc-store-versions.test.ts` covers an install of
those modules from before versions.

To make a fixture for another release:

1. `git worktree add /tmp/release <tag>` and link this checkout's `node_modules` into it.
2. Start that release's `createFableWhatsAppAgent({ dataDir, autoConnect: false })` on an empty
   directory, add the synthetic rows the test checks, and shut it down.
3. `bun scripts/dump-sqlite-fixture.ts <dataDir> tests/fixtures/data-<tag> "<header>"`.
