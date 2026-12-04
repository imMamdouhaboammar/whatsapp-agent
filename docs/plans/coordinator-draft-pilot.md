# Local coordinator draft pilot

This is a fixture-only, read-and-draft verification. It has one synthetic project and returns a fixed sample draft. The sample is not an analysis of the text you enter. The server uses in-memory SQLite; restarting clears sessions and draft receipts. No live AI model, WhatsApp sends, approvals, or activation are wired.

From this worktree:

```sh
bun install --frozen-lockfile
(cd ui && bun install --frozen-lockfile)
bash scripts/start-coordinator-draft-pilot.sh
```

Choose a local token at the prompt. Open `http://127.0.0.1:43280/coordinator-draft-pilot.html` and enter the same token. Select the synthetic project, enter a goal, and request a review. Submit the unchanged goal again to check that the same draft is returned. Edits start a new request. Select sign out to check that the old view disappears.

Both servers listen on loopback only. Press Ctrl+C in the launcher terminal to stop them. Optional ports: `COORDINATOR_PILOT_UI_PORT` (default `43280`), `COORDINATOR_DRAFT_PILOT_PORT` (default `4319`). Do not put production data or credentials into this fixture.
