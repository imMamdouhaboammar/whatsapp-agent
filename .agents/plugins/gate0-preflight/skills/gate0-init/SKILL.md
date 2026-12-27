---
name: gate0-init
description: >-
  Initialize, vendor, or link Gate 0 Preflight (MCP, Hooks, Rules, Skills, Subagents) directly into any local
  project repository. Automates local .agents/plugins/gate0-preflight vendoring, AGENTS.md invariant injection,
  Failure-lessons registry scaffolding, and .gitignore hardening.
  Trigger on: /gate0-init, /init-gate0, /install-gate0, "تثبيت gate0", "تهيئة gate0", "init gate0 in project",
  "vendor gate0", "install gate0 locally".
---

# Gate 0 Project Initializer (`gate0-init`)

A deterministic initialization workflow and automation script to install, vendor, or link the complete **Gate 0 Preflight Suite** directly into any local project repository.

---

## Why Project-Level Installation?

$$\text{Global Config} \xrightarrow{\text{Fragile Across Environments}} \text{Session Skew} \quad \implies \quad \text{Project-Local Gate 0} \xrightarrow{\text{Vendored Invariants}} \text{100% Deterministic Guard}$$

1. **Zero External Reliance**: The repository carries its own Gate 0 MCP server, hooks, rules, skills, and subagents in `.agents/plugins/gate0-preflight/`.
2. **Team & CI Portability**: Any developer or AI agent cloning the repository immediately inherits the Remote Diff Guard, Autonomous Capability Router, and Failure Lessons framework without installing global plugins.
3. **Hermetic Invariant Preservation**: Guarantees that local project conventions, failure dossiers, and non-interactive hygiene rules are enforced identically across all machines and workspaces.

---

## Architecture of Installed Assets

```mermaid
flowchart TD
    Init["gate0-init (CLI / Skill)"] --> P[".agents/plugins/gate0-preflight/"]
    P --> MCP["mcp/server.js (gate0 MCP)"]
    P --> Hooks["hooks.json + capability-preflight.js + remote-diff-guard.js"]
    P --> Rules["rules/AGENTS.md"]
    P --> Sub["agents/gate0-sentinel/agent.md"]
    P --> Sk["skills/ (session-learnings, failure-lessons, repo-clean-sync-release, gate0-init)"]
    Init --> A["AGENTS.md (Invariants 1-4)"]
    Init --> F["Failure-lessons/lessons-index.md"]
    Init --> G[".gitignore (Security & Hygiene Exclusions)"]
```

---

## Quick Start Commands

```bash
# Initialize current project repository (Vendoring mode - Recommended)
python3 /Users/mamdouhaboammar/plugins/gate0-preflight/skills/gate0-init/scripts/init_gate0.py

# Initialize in symlink mode (for local plugin development)
python3 /Users/mamdouhaboammar/plugins/gate0-preflight/skills/gate0-init/scripts/init_gate0.py --mode link

# Initialize a specific target repository path
python3 /Users/mamdouhaboammar/plugins/gate0-preflight/skills/gate0-init/scripts/init_gate0.py /path/to/my-repo

# Overwrite existing project installation
python3 /Users/mamdouhaboammar/plugins/gate0-preflight/skills/gate0-init/scripts/init_gate0.py --force

# Preview actions without touching disk
python3 /Users/mamdouhaboammar/plugins/gate0-preflight/skills/gate0-init/scripts/init_gate0.py --dry-run
```

---

## Execution Matrix & Options

| Option | Flag | Description | Default |
| :--- | :--- | :--- | :--- |
| **Target Directory** | `[target_dir]` | Path to project repository (auto-resolves Git root). | `.` (CWD) |
| **Vendor Mode** | `--mode vendor` | Copies full self-contained plugin into `.agents/plugins/gate0-preflight`. | Selected |
| **Link Mode** | `--mode link` | Symlinks to central plugin directory. | Optional |
| **Force Overwrite** | `--force, -f` | Replaces existing `.agents/plugins/gate0-preflight` installation. | `false` |
| **Dry Run** | `--dry-run` | Simulates and logs actions without modifying files. | `false` |
| **JSON Output** | `--json` | Returns machine-readable structured JSON result. | `false` |

---

## What Gets Configured

### 1. Self-Contained Plugin (`.agents/plugins/gate0-preflight/`)
Vendors the complete plugin directory containing:
- `plugin.json` (v1.3.0 manifest).
- `mcp/server.js` (Zero-dependency JSON-RPC stdio server exposing 10 tools).
- `mcp_config.json` (Configured with portable `${PLUGIN_ROOT}/mcp/server.js`).
- `hooks.json` (PreInvocation & PreToolUse remote diff hooks).
- `hooks/capability-preflight.js` & `hooks/remote-diff-guard.js`.
- `rules/AGENTS.md`.
- `agents/gate0-sentinel/agent.md`.

### 2. Project Invariant Directives (`AGENTS.md`)
Appends or injects the 4 non-negotiable Gate 0 directives:
1. **GitHub-First Remote Diff Invariant**: Enforces `GitHub >> Local >> GitHub`.
2. **Deterministic PreToolUse Invariant**: Physical `decision: deny` hooks.
3. **Autonomous Capability Routing Invariant**: Zero manual user `@mentions`.
4. **Non-Interactive Automation Invariant**: Prevents background process hangs.

### 3. Central Failure Lessons Registry (`Failure-lessons/`)
Creates `Failure-lessons/lessons-index.md` and initializes the directory for 14-section post-mortems and regression test links.

### 4. Git Security & Hygiene (`.gitignore`)
Appends essential patterns:
- `*worktrees/`
- `agent-kernel/env-vault/`
- `*.pem`, `*.key`
- `.anti-slop/scratch/`

---

## Verification Protocol

After initialization, verify the project installation:

```bash
# 1. Test local MCP server responsiveness via JSON-RPC
echo '{"jsonrpc":"2.0","id":1,"method":"ping"}' | bun .agents/plugins/gate0-preflight/mcp/server.js

# 2. Check local tools list
echo '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' | bun .agents/plugins/gate0-preflight/mcp/server.js

# 3. Verify Failure Lessons schema
python3 .agents/plugins/gate0-preflight/skills/session-learnings/scripts/extract_session_learnings.py audit
```
