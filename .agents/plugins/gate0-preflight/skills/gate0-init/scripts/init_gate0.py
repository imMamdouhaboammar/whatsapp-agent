#!/usr/bin/env python3
"""
init_gate0.py - Universal Project Initializer for Gate 0 Preflight Suite.
Installs, vendors, or links the Gate 0 Preflight plugin (MCP, Hooks, Rules, Skills, Subagents)
directly into any target project repository with zero external pip dependencies.
"""

import argparse
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

SOURCE_PLUGIN_DIR = Path(__file__).resolve().parents[3]

GATE0_AGENTS_DIRECTIVES = """
<!-- gate0-preflight:start -->
## Gate 0 Preflight & Engineering Invariants
1. **The GitHub-First Remote Diff Invariant (GitHub >> Local >> GitHub):** Before modifying ANY file in a git repository with an upstream remote, the agent MUST NOT make blind local edits. Always verify remote status (`git fetch && git diff HEAD..@{u} -- <file>`) and reconcile (`git pull --rebase`) before modifying code to prevent clobbering remote work. Details in `Failure-lessons/remote-diff-guard.md`.
2. **The Deterministic PreToolUse & High-Priority Placement Invariant:** Agent lifecycle hooks must enforce physical admission gates (`decision: deny` on PreToolUse) rather than passive advisory logging; critical behavioral invariants must reside within high-priority context to guarantee zero-truncation context ingestion. Details in `Failure-lessons/passive-hook-weakness.md`.
3. **The Autonomous Capability & Tool Routing Invariant:** The user will NOT explicitly mention, tag, or @mention skills or MCP tools. The agent MUST autonomously infer the domain from user intent, execute auto-assigned specialist capabilities, and invoke native MCPs/CLIs directly before writing code. Details in `Failure-lessons/autonomous-routing-discipline.md`.
4. **The Non-Interactive Automation Invariant:** All unattended scripts, git operations, and background tasks must execute with non-interactive flags (`--yes`, `-f`, `git branch -D`, or `input=''`) to prevent process deadlocks on standard input prompts. Details in `Failure-lessons/interactive-script-background-hang.md`.
<!-- gate0-preflight:end -->
"""

STARTER_LESSONS_INDEX = """# Failure Lessons Registry & Invariant Index

Central engineering registry tracking failure analyses, root causes, and project invariants learned from development sessions.

---

## Registry Table

| Lesson | Failure Class | Prevention Rule | System | Status | Document |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Remote Diff Guard** | Concurrent Remote Overwrite | Verify remote diffs before local file edits (`GitHub >> Local >> GitHub`) | Git / PreToolUse | Active | [remote-diff-guard.md](./remote-diff-guard.md) |
| **Passive Hook Weakness** | Advisory Hook Ineffectiveness | Enforce deterministic PreToolUse denial and top-2KB rule placement | Agent Kernel / Hooks | Active | [passive-hook-weakness.md](./passive-hook-weakness.md) |
| **Autonomous Routing** | Manual @mention Overhead | Infer domain intent and auto-assign tools/MCPs without user prompt | Gate 0 / Router | Active | [autonomous-routing-discipline.md](./autonomous-routing-discipline.md) |
| **Interactive Background Hang** | Unattended Task Deadlock | Force non-interactive flags (`--yes`, `-f`, `stdin=""`) on background CLIs | Background Tasks / CLI | Active | [interactive-script-background-hang.md](./interactive-script-background-hang.md) |

---

## Rules We Now Enforce

1. **The GitHub-First Remote Diff Invariant:** Inspect incoming diffs before modifying local tracking files.
2. **The Deterministic PreToolUse Gate:** Physically enforce gates via PreToolUse interception.
3. **The Autonomous Capability Routing:** Autonomously infer tools from intent without requiring user tags.
4. **The Non-Interactive Automation:** Force non-interactive options on all background operations.
"""

MANDATORY_GITIGNORE_PATTERNS = [
    "# Zero-Slop & Environment Hygiene",
    "agent-kernel/env-vault/",
    "*worktrees/",
    "*.wave.*",
    "coordinator.*/",
    "*.pem",
    "*.key",
    ".anti-slop/scratch/",
]


def resolve_project_root(target: Path) -> Path:
    """Find git top-level directory or fallback to target path."""
    try:
        res = subprocess.run(
            ["git", "rev-parse", "--show-toplevel"],
            cwd=target,
            capture_output=True,
            text=True,
            check=True,
        )
        return Path(res.stdout.strip())
    except Exception:
        return target.resolve()


def setup_plugin_directory(project_root: Path, mode: str, force: bool, dry_run: bool) -> dict:
    """Install or link the gate0-preflight plugin inside .agents/plugins/."""
    plugins_dir = project_root / ".agents" / "plugins"
    dest_plugin = plugins_dir / "gate0-preflight"

    result = {
        "destination": str(dest_plugin),
        "mode": mode,
        "action": "skipped",
    }

    if dry_run:
        result["action"] = f"would_{mode}"
        return result

    plugins_dir.mkdir(parents=True, exist_ok=True)

    if dest_plugin.exists() or dest_plugin.is_symlink():
        if not force:
            result["action"] = "already_exists"
            return result
        if dest_plugin.is_symlink() or dest_plugin.is_file():
            dest_plugin.unlink()
        else:
            shutil.rmtree(dest_plugin)

    if mode == "link":
        dest_plugin.symlink_to(SOURCE_PLUGIN_DIR, target_is_directory=True)
        result["action"] = "symlinked"
    else:
        # Vendor (copy)
        shutil.copytree(
            SOURCE_PLUGIN_DIR,
            dest_plugin,
            ignore=shutil.ignore_patterns(".git", "__pycache__", ".DS_Store", "node_modules"),
        )
        result["action"] = "vendored"

    # Ensure mcp_config.json uses portable ${PLUGIN_ROOT}
    mcp_cfg_path = dest_plugin / "mcp_config.json"
    if mcp_cfg_path.exists():
        try:
            cfg = json.loads(mcp_cfg_path.read_text(encoding="utf-8"))
            if "mcpServers" in cfg and "gate0" in cfg["mcpServers"]:
                cfg["mcpServers"]["gate0"]["args"] = ["${PLUGIN_ROOT}/mcp/server.js"]
                mcp_cfg_path.write_text(json.dumps(cfg, indent=2) + "\n", encoding="utf-8")
        except Exception:
            pass

    return result


def setup_skills(project_root: Path, dry_run: bool) -> list:
    """Ensure project-level .agents/skills/ has links to gate0 skills."""
    skills_dir = project_root / ".agents" / "skills"
    installed = []

    skills_to_link = [
        "gate0-init",
        "session-learnings",
        "failure-lessons",
        "repo-clean-sync-release",
    ]

    if dry_run:
        return [f"would_link:{s}" for s in skills_to_link]

    skills_dir.mkdir(parents=True, exist_ok=True)

    plugin_skills_base = project_root / ".agents" / "plugins" / "gate0-preflight" / "skills"
    fallback_skills_base = SOURCE_PLUGIN_DIR / "skills"

    for skill in skills_to_link:
        target_link = skills_dir / skill
        src_path = plugin_skills_base / skill
        if not src_path.exists():
            src_path = fallback_skills_base / skill

        if target_link.exists() or target_link.is_symlink():
            if target_link.is_symlink() and target_link.resolve() == src_path.resolve():
                installed.append(f"{skill} (present)")
                continue
            if target_link.is_symlink():
                target_link.unlink()
            elif target_link.is_dir():
                # Already exists as directory, keep it
                installed.append(f"{skill} (dir)")
                continue

        if src_path.exists():
            # Relative symlink for maximum portability across machines/checkouts
            try:
                rel_src = os.path.relpath(src_path, skills_dir)
                target_link.symlink_to(rel_src, target_is_directory=True)
                installed.append(f"{skill} (linked)")
            except Exception:
                target_link.symlink_to(src_path.resolve(), target_is_directory=True)
                installed.append(f"{skill} (abs_linked)")

    return installed


def setup_agents(project_root: Path, dry_run: bool) -> list:
    """Ensure project-level .agents/agents/ has gate0-sentinel."""
    agents_dir = project_root / ".agents" / "agents"
    installed = []

    if dry_run:
        return ["would_link:gate0-sentinel"]

    agents_dir.mkdir(parents=True, exist_ok=True)
    target_link = agents_dir / "gate0-sentinel"
    src_path = project_root / ".agents" / "plugins" / "gate0-preflight" / "agents" / "gate0-sentinel"
    if not src_path.exists():
        src_path = SOURCE_PLUGIN_DIR / "agents" / "gate0-sentinel"

    if target_link.exists() or target_link.is_symlink():
        if target_link.is_symlink() and target_link.resolve() == src_path.resolve():
            return ["gate0-sentinel (present)"]
        if target_link.is_symlink():
            target_link.unlink()

    if src_path.exists():
        try:
            rel_src = os.path.relpath(src_path, agents_dir)
            target_link.symlink_to(rel_src, target_is_directory=True)
            installed.append("gate0-sentinel (linked)")
        except Exception:
            target_link.symlink_to(src_path.resolve(), target_is_directory=True)
            installed.append("gate0-sentinel (abs_linked)")

    return installed


def setup_agents_md(project_root: Path, dry_run: bool) -> str:
    """Inject Gate 0 Invariants into AGENTS.md."""
    agents_path = project_root / "AGENTS.md"

    if dry_run:
        return "would_update" if agents_path.exists() else "would_create"

    if not agents_path.exists():
        content = (
            f"# AGENTS.md\n\n"
            f"> Operating rules and behavioral guidelines for AI coding agents working on this repository.\n\n"
            f"## Repository Mission\n\n"
            f"Standard repository operating under Gate 0 Preflight & Anti-Slop engineering standards.\n\n"
            f"## Directives for AI Agents\n"
            f"{GATE0_AGENTS_DIRECTIVES}\n"
        )
        agents_path.write_text(content, encoding="utf-8")
        return "created"

    existing = agents_path.read_text(encoding="utf-8")
    if "The GitHub-First Remote Diff Invariant" in existing and "The Autonomous Capability" in existing:
        return "already_present"

    # Append before <!-- anti-slop-engineering:start --> or at end
    if "<!-- anti-slop-engineering:start -->" in existing:
        updated = existing.replace(
            "<!-- anti-slop-engineering:start -->",
            f"{GATE0_AGENTS_DIRECTIVES.strip()}\n\n<!-- anti-slop-engineering:start -->",
        )
    else:
        updated = f"{existing.rstrip()}\n\n{GATE0_AGENTS_DIRECTIVES.strip()}\n"

    agents_path.write_text(updated, encoding="utf-8")
    return "updated"


def setup_failure_lessons(project_root: Path, dry_run: bool) -> str:
    """Initialize Failure-lessons/ and lessons-index.md."""
    fl_dir = project_root / "Failure-lessons"
    index_file = fl_dir / "lessons-index.md"

    if dry_run:
        return "would_create" if not index_file.exists() else "present"

    fl_dir.mkdir(parents=True, exist_ok=True)
    if not index_file.exists():
        index_file.write_text(STARTER_LESSONS_INDEX, encoding="utf-8")
        return "created"
    return "present"


def setup_gitignore(project_root: Path, dry_run: bool) -> list:
    """Audit and update .gitignore with mandatory patterns."""
    gi_path = project_root / ".gitignore"
    added = []

    if dry_run:
        return ["would_audit"]

    existing = gi_path.read_text(encoding="utf-8") if gi_path.exists() else ""
    existing_lines = set(line.strip() for line in existing.splitlines())

    missing = [pat for pat in MANDATORY_GITIGNORE_PATTERNS if pat not in existing_lines and not pat.startswith("#")]

    if missing:
        append_block = "\n" + "\n".join(MANDATORY_GITIGNORE_PATTERNS) + "\n"
        with gi_path.open("a", encoding="utf-8") as f:
            f.write(append_block)
        added = missing

    return added


def verify_installation(project_root: Path) -> dict:
    """Verify that local gate0 server responds via JSON-RPC."""
    server_path = project_root / ".agents" / "plugins" / "gate0-preflight" / "mcp" / "server.js"
    if not server_path.exists():
        return {"status": "error", "error": f"Server file not found: {server_path}"}

    runtime = shutil.which("bun") or shutil.which("node")
    if not runtime:
        return {"status": "warning", "warning": "Neither 'bun' nor 'node' found on PATH"}

    ping_payload = json.dumps({"jsonrpc": "2.0", "id": 1, "method": "ping"}) + "\n"
    try:
        proc = subprocess.run(
            [runtime, str(server_path)],
            input=ping_payload,
            capture_output=True,
            text=True,
            timeout=5,
        )
        if proc.returncode == 0 and '"result"' in proc.stdout:
            return {"status": "ok", "runtime": Path(runtime).name, "ping": "passed"}
        return {"status": "fail", "exit_code": proc.returncode, "stderr": proc.stderr[:200]}
    except Exception as e:
        return {"status": "error", "error": str(e)}


def main():
    parser = argparse.ArgumentParser(
        description="Universal Project Initializer for Gate 0 Preflight Suite",
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    parser.add_argument(
        "target_dir",
        nargs="?",
        default=".",
        help="Target project directory to initialize (default: current directory)",
    )
    parser.add_argument(
        "--mode",
        choices=["vendor", "link"],
        default="vendor",
        help="Installation mode: 'vendor' (self-contained copy) or 'link' (symlink). Default: vendor",
    )
    parser.add_argument(
        "--force",
        "-f",
        action="store_true",
        help="Overwrite existing installation if present",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Simulate the installation without writing changes to disk",
    )
    parser.add_argument(
        "--json",
        action="store_true",
        help="Output results in JSON format",
    )

    args = parser.parse_args()

    target_path = Path(args.target_dir).resolve()
    project_root = resolve_project_root(target_path)

    report = {
        "project_root": str(project_root),
        "mode": args.mode,
        "dry_run": args.dry_run,
        "plugin": setup_plugin_directory(project_root, args.mode, args.force, args.dry_run),
        "skills": setup_skills(project_root, args.dry_run),
        "agents": setup_agents(project_root, args.dry_run),
        "agents_md": setup_agents_md(project_root, args.dry_run),
        "failure_lessons": setup_failure_lessons(project_root, args.dry_run),
        "gitignore_added": setup_gitignore(project_root, args.dry_run),
        "verification": verify_installation(project_root) if not args.dry_run else {"status": "skipped_on_dry_run"},
    }

    if args.json:
        print(json.dumps(report, indent=2))
        return 0

    print("=" * 60)
    print("🚀 GATE 0 PREFLIGHT PROJECT INITIALIZATION")
    print("=" * 60)
    print(f"📁 Project Root:      {report['project_root']}")
    print(f"📦 Installation Mode: {report['mode']} ({report['plugin']['action']})")
    print(f"🧩 Plugin Path:       {report['plugin']['destination']}")
    print(f"🛠️  Skills Installed:  {', '.join(report['skills'])}")
    print(f"🤖 Subagents:         {', '.join(report['agents'])}")
    print(f"📜 AGENTS.md Status:  {report['agents_md']}")
    print(f"📚 Failure-lessons:   {report['failure_lessons']}")
    print(f"🔒 .gitignore Audit:  {len(report['gitignore_added'])} rule(s) appended")
    print(f"⚡ MCP Verification:  {report['verification'].get('status', 'unknown').upper()}")
    print("=" * 60)

    if report["verification"].get("status") == "ok":
        print("🎉 SUCCESS: Gate 0 Preflight is ready for local project execution!")
        print("💡 The agent in this project will now enforce Gate 0 invariants autonomously.")
        return 0
    elif args.dry_run:
        print("🔎 Dry run complete. No files were modified.")
        return 0
    else:
        print(f"⚠️  Verification warning: {report['verification']}")
        return 0


if __name__ == "__main__":
    sys.exit(main())
