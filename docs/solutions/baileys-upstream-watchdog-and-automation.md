# Baileys Upstream Watchdog & Automated Sync Architecture

## 1. Executive Summary

This document specifies the architecture, operational workflow, and local invariant guards for the automated `@whiskeysockets/baileys` Upstream Watchdog (`.github/workflows/baileys-watchdog.yml` and `scripts/baileys-watchdog.ts`).

The watchdog runs 3 times daily (`0 2,10,18 * * *` UTC) to detect upstream npm releases and GitHub commits, perform automated patch compatibility and risk assessments, maintain a single consolidated tracking issue, and generate an immediate execution directive for the AI agent and maintainers.

## 2. Architecture & Workflow

```mermaid
flowchart TD
    CRON["GitHub Actions Schedule (3x daily: 02:00, 10:00, 18:00 UTC)"] --> TRIGGER["baileys-watchdog.yml"]
    DISPATCH["Manual workflow_dispatch (force / dry_run)"] --> TRIGGER
    TRIGGER --> ENGINE["scripts/baileys-watchdog.ts"]

    subgraph ENGINE_CORE ["Watchdog Engine (Bun Runtime)"]
      FETCH_NPM["Fetch npm dist-tags (latest, next, pinned)"]
      FETCH_GH["Fetch GitHub Commits & Releases"]
      EVAL_SEMVER["Semver & Update Classification (patch / minor / major)"]
      EVAL_PATCH["Patch Compatibility & Invariant Assessment"]
      GEN_DIRECTIVE["AI Agent Directive Generator"]
      STATE_CHECK["Idempotency State Check (<!-- BAILEYS_WATCHDOG_STATE -->)"]
    end

    ENGINE --> FETCH_NPM
    ENGINE --> FETCH_GH
    FETCH_NPM & FETCH_GH --> EVAL_SEMVER
    EVAL_SEMVER --> EVAL_PATCH
    EVAL_PATCH --> GEN_DIRECTIVE
    GEN_DIRECTIVE --> STATE_CHECK

    STATE_CHECK -->|"Identical State (No new version/commits)"| SKIP["Skip (No-op / Zero noise)"]
    STATE_CHECK -->|"New Version or Commit Detected"| RECONCILE["Consolidated Issue Manager"]

    subgraph RECONCILE_OUTPUT ["GitHub Issues API"]
      RECONCILE -->|"No open issue"| CREATE_ISSUE["Create Issue: 'baileys-upstream-sync'"]
      RECONCILE -->|"Issue exists"| UPDATE_ISSUE["Update Issue Body & Post Incremental Comment"]
    end
```

## 3. Local Repository Invariants & Risk Assessment

When upstream changes arrive, the engine checks them against local repository invariants:

1. **`patch-baileys.mjs` Compatibility**:
   - `PINNED_FAMILY = /^7\./`: Verifies that upstream does not bump past major version `7.x.x`. A major bump is flagged as **`CRITICAL`**.
   - `passive: false`: Ensures the socket option patch target remains present in `make-socket.js`.
   - `lidDbMigrated`: Ensures LID migration patches remain compatible with upstream signal repository structure.

2. **FL-055 Credential Handshake Invariant**:
   - `src/transport/whatsapp-socket.ts`: Ensures `creds.me` is verified and `creds.registered === false` does not trigger an infinite credential purge loop across pairing restarts. Upstream commits touching `creds`, `auth`, `keys`, `session`, or `registration` are flagged as **`HIGH`** risk.

3. **FL-057 Offline Batch Drain & Pino Logger Invariant**:
   - Ensures `offline_preview` full drain in `patch-baileys.mjs` and Pino log level `warn` (never `'silent'`) are preserved so offline queues do not silently stall inbound messages. Upstream commits touching `offline`, `batch`, `history`, or `sync` are flagged as **`HIGH`** risk.

### Risk Level Matrix

| Level | Condition | Required Action |
| :--- | :--- | :--- |
| **CRITICAL** | Major version bump (`7.x` -> `8.x`) or incompatible `PINNED_FAMILY` | Immediate maintainer review; do not auto-merge; evaluate breaking API changes. |
| **HIGH** | Minor bump or commits touching auth, LID, offline batch, crypto, or session handling | Run full patch suite, verify against FL-055 and FL-057, test with physical/mocked socket. |
| **MEDIUM** | Routine minor bump with non-critical commits | Update dependency, run `patch-baileys.mjs`, run full test pyramid. |
| **LOW** | Patch bump (`x.x.Z`) with documentation, chore, or typing updates | Fast-track update and verification. |

## 4. Idempotency & Issue Consolidation Protocol

To prevent notification spam:
1. Every report embeds a hidden, machine-parseable HTML comment:
   ```html
   <!-- BAILEYS_WATCHDOG_STATE: {"pinnedVersion":"7.1.1","latestVersion":"7.2.1","latestCommitSha":"9841cdb...","updateKind":"minor","riskLevel":"HIGH"} -->
   ```
2. The engine searches for an existing open issue with the label `baileys-upstream-sync`.
3. If an open issue exists and its embedded state matches the current upstream state, the run terminates immediately with zero comments or modifications.
4. If upstream has advanced (new version or new commit), the existing issue body is updated in place, and a concise update comment is appended with the delta.

## 5. Agent Execution Directive (أكشن فوري)

The consolidated issue includes an actionable prompt directive:
- **Branch**: `git checkout -b feat/baileys-update-<version>`
- **Install**: `bun add @whiskeysockets/baileys@<version>`
- **Patch**: `node patch-baileys.mjs` and `bun test tests/patch-baileys.test.ts`
- **Verify**: `bun test` and `cd ui && bun test:ui && bun run build`
- **Safety**: Verify FL-055 (`creds.me` auth flow) and FL-057 (`offline_batch` drain).
- **PR**: Push branch and open a PR referencing the tracking issue.
