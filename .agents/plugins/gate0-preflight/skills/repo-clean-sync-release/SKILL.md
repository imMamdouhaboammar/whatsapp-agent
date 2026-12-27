---
name: repo-clean-sync-release
description: >-
  Universal repository cleanup, branch/worktree pruning, pre-push testing, remote sync (GitHub >> Local >> GitHub),
  PR bot comments triage, .gitignore hardening, release tagging, and workspace hygiene workflow.
  Use when asked to: "ظبط الريبو", "نضف الوركتري والفروع", "ادمج الشغل وادفع للماين", "راقب البوتات وصلح",
  "clean repo", "prune worktrees", "sync to main", "triage bot comments", "harden gitignore", or prepare a clean release.
---

# Repository Cleanup, Sync & Release Workflow (`repo-clean-sync-release`)

A battle-tested 8-phase workflow for comprehensive repository housekeeping, safe uncommitted work integration, branch/worktree lifecycle disposal, GitHub remote reconciliation, PR bot review triage, `.gitignore` leakage prevention, and clean release delivery.

---

## The 8 Execution Phases

```mermaid
flowchart TD
    P1["Phase 1: Uncommitted Work Audit & Commit"] --> P2["Phase 2: Multi-Tier Pre-Push Testing"]
    P2 --> P3["Phase 3: Remote Sync (GitHub >> Local >> GitHub)"]
    P3 --> P4["Phase 4: Worktree & Merged Branch Pruning"]
    P4 --> P5["Phase 5: PR & Bot Comments Triage (CodeRabbit/CI)"]
    P5 --> P6["Phase 6: .gitignore Hardening & Secret Defense"]
    P6 --> P7["Phase 7: Release Versioning & Tagging"]
    P7 --> P8["Phase 8: Final Workspace Verification"]
```

---

### Phase 1: Uncommitted Work Audit & Reconciliation

Never discard or blind-reset uncommitted local work. Audit all modified and untracked files before pulling or switching branches:

1. **Inspect Working Tree:**
   ```bash
   git status --short
   git diff --stat
   ```
2. **Categorize Changes:**
   - **Session Learnings / Documentation:** files like `Failure-lessons/`, `docs/session-learnings/`, `AGENTS.md` invariants.
   - **Feature & Bugfix Implementations:** core source files under `src/`, `services/`, `lib/`, `scripts/`.
   - **Test Additions:** unit, integration, and guard test suites under `tests/`.
   - **Incidental Clutter:** temporary scratch files, wave logs, local test outputs (route to `.gitignore`).
3. **Commit Cleanly:**
   ```bash
   git add <intended-files>
   git commit -m "<type>(<scope>): <concise descriptive message>"
   ```
   *If work is incomplete or in-flight, create an isolated tracking branch:*
   ```bash
   git checkout -b feat/in-flight-session-work
   git commit -m "wip: checkpoint session work before upstream reconciliation"
   git checkout main
   ```

---

### Phase 2: Multi-Tier Pre-Push Testing & Quality Gates

Never push unverified code to remote. Execute all polyglot test tiers locally:

```bash
# 1. Python Test Suite & Diff Guards
python3 -m unittest discover -s tests -v
python3 scripts/diff_guard.py --base HEAD
python3 scripts/sre_guard.py --base HEAD --strict

# 2. Rust Engine (if applicable)
if [ -d "services/anti-slop-rust" ]; then
  cargo test --manifest-path services/anti-slop-rust/Cargo.toml --all-targets --locked
  cargo clippy --manifest-path services/anti-slop-rust/Cargo.toml --all-targets -- -D warnings
fi

# 3. Go Microservice (if applicable)
if [ -d "services/toil-guard-go" ]; then
  go test -race ./...
  go vet ./...
fi

# 4. JavaScript / TypeScript & Package Integrity
if [ -f "package.json" ]; then
  bun test || npm test
fi
```

---

### Phase 3: Remote Reconciliation (GitHub >> Local >> GitHub)

Enforce the **GitHub-First Remote Diff Invariant**: remote work pushed from other workspaces or machines must be reconciled before pushing:

1. **Fetch Latest Upstream State:**
   ```bash
   git fetch --prune origin
   ```
2. **Inspect Upstream Commits:**
   ```bash
   git log --oneline HEAD..origin/main
   git diff HEAD..origin/main --stat
   ```
3. **Reconcile Branch `main`:**
   ```bash
   git checkout main
   git pull --rebase origin main
   ```

---

### Phase 4: Worktree & Merged Branch Pruning

Clean up stale worktrees and merged branches to prevent disk bloat and agent confusion:

1. **Prune Dead Worktrees:**
   ```bash
   git worktree prune -v
   ```
2. **Remove Finished Worktree Directories:**
   ```bash
   # List active worktrees
   git worktree list
   
   # Remove finished worktrees
   git worktree remove <worktree-path>
   ```
3. **Identify & Delete Merged Local Branches:**
   ```bash
   # List branches already merged into origin/main
   git branch --merged origin/main | grep -v '^\*' | grep -v 'main$' | grep -v 'master$'
   
   # Delete safely
   git branch --merged origin/main | grep -v '^\*' | grep -v 'main$' | grep -v 'master$' | xargs -n 1 git branch -d
   ```
4. **Delete Stale Tracking Remotes:**
   ```bash
   git remote prune origin
   ```

---

### Phase 5: PR & Bot Comments Triage (Treat & Make Mergeable)

Monitor and resolve feedback from automated reviewers and bots (CodeRabbit, Sonar, Woden, Dependabot):

1. **List Open PRs:**
   ```bash
   gh pr list --state open
   ```
2. **Inspect PR Checks & Bot Comments:**
   ```bash
   # Check CI status
   gh pr checks <pr-number>
   
   # Read bot reviews and comments
   gh pr view <pr-number> --comments
   ```
3. **Treat Findings & Resolve Conflicts:**
   - For merge conflicts: checkout the branch, rebase onto `origin/main`, resolve conflicts, test, and force-push with lease (`git push --force-with-lease`).
   - For CodeRabbit / Linter / SRE findings: address the exact line mentioned, run tests locally, and push the fix commit.
4. **Merge Completed PRs:**
   ```bash
   # Squash and merge once all checks are green and comments treated
   gh pr merge <pr-number> --squash --delete-branch
   ```

---

### Phase 6: `.gitignore` Hardening & Secret Defense

Not everything belongs in public version control. Audit and harden `.gitignore`:

1. **Mandatory Exclusion Categories:**
   - **Credentials & Envs:** `.env`, `.env.*`, `*.pem`, `*.key`, `*secret*`, `*credentials*`.
   - **Agent & Machine States:** `.agents/`, `.fable/`, `agent-kernel/env-vault/`, `.gemini/`.
   - **Worktrees & Wave Clutter:** `*worktrees/`, `*.wave.*`, `anti-slop-wave.*/`, `coordinator.*/`.
   - **Build & Dependency Artifacts:** `node_modules/`, `dist/`, `build/`, `target/`, `__pycache__/`, `*.pyc`.
   - **OS & Editor Artifacts:** `.DS_Store`, `.idea/`, `.vscode/`, `*.swp`.
2. **Verify Untracked Cleanliness:**
   ```bash
   # Ensure no sensitive or clutter files are tracked
   git status --ignored
   ```

---

### Phase 7: Release Versioning & Tagging

Synchronize version numbers and create annotated Git release tags:

1. **Verify Version Alignment across Manifests:**
   - `package.json` (`version`)
   - `CITATION.cff` (`version`)
   - `CHANGELOG.md` (`## [X.Y.Z]`)
   - `Cargo.toml` / `pyproject.toml`
2. **Tag Release:**
   ```bash
   # Inspect existing tags
   git tag -l -n1
   
   # Create annotated tag
   git tag -a vX.Y.Z -m "Release vX.Y.Z across all packages and engines"
   
   # Push commits and tags to origin
   git push origin main
   git push origin --tags
   ```

---

### Phase 8: Final Workspace Verification

Assert that the local environment has reached zero-slop stability:

```bash
# 1. Working tree must be 100% clean
git status

# 2. Branch must be synchronized with origin
git log -1 HEAD
git diff HEAD..origin/main

# 3. Worktree list contains only the root repo
git worktree list
```

---

## Automated Execution Script

Run the automated helper script in this skill package:

```bash
python3 /Users/mamdouhaboammar/plugins/gate0-preflight/skills/repo-clean-sync-release/scripts/clean_sync_release.py --all
```
