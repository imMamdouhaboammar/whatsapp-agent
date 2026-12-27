#!/usr/bin/env python3
"""
clean_sync_release.py - Automated repository hygiene, worktree/branch pruning,
pre-push testing, PR triage, and .gitignore auditing.
"""

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path


def run_cmd(cmd, cwd=None, check=False):
    """Execute shell command and return stdout string."""
    try:
        res = subprocess.run(
            cmd,
            shell=True,
            cwd=cwd or os.getcwd(),
            check=check,
            capture_output=True,
            text=True,
        )
        return res.returncode, res.stdout.strip(), res.stderr.strip()
    except Exception as e:
        return 1, "", str(e)


def cmd_status():
    """Report repository sync status, uncommitted changes, worktrees, and PRs."""
    print("=" * 60)
    print("📊 REPOSITORY STATUS AUDIT")
    print("=" * 60)

    # 1. Uncommitted files
    code, out, _ = run_cmd("git status --short")
    if out:
        print("\n[!] Uncommitted Changes Detected:")
        print(out)
    else:
        print("\n[✓] Working tree is clean (no uncommitted changes)")

    # 2. Branch sync with upstream
    code, branch, _ = run_cmd("git rev-parse --abbrev-ref HEAD")
    code, sync_status, _ = run_cmd("git status -sb")
    print(f"\n[•] Active Branch: {branch}")
    behind_match = re.search(r"\[behind\s+(\d+)\]", sync_status)
    ahead_match = re.search(r"\[ahead\s+(\d+)\]", sync_status)
    if behind_match:
        print(f"    ⚠️  BEHIND remote by {behind_match.group(1)} commit(s)")
    if ahead_match:
        print(f"    ⬆️  AHEAD of remote by {ahead_match.group(1)} commit(s)")
    if not behind_match and not ahead_match:
        print("    [✓] In sync with tracking remote")

    # 3. Worktrees
    code, wt_out, _ = run_cmd("git worktree list")
    lines = wt_out.splitlines() if wt_out else []
    print(f"\n[•] Active Worktrees ({len(lines)}):")
    for l in lines:
        print(f"    - {l}")

    # 4. Merged branches
    code, merged_out, _ = run_cmd("git branch --merged origin/main")
    merged_branches = [
        b.strip()
        for b in merged_out.splitlines()
        if b.strip() and not b.startswith("*") and b.strip() not in ("main", "master")
    ]
    print(f"\n[•] Branches Merged into origin/main ({len(merged_branches)}):")
    for b in merged_branches:
        print(f"    - {b}")

    # 5. Open PRs (if gh cli is available)
    code, pr_out, _ = run_cmd("gh pr list --state open --limit 10")
    if code == 0 and pr_out:
        print("\n[•] Open Pull Requests:")
        print(pr_out)


def cmd_prune_worktrees(dry_run=False):
    """Prune deleted worktrees and report remaining."""
    print("=" * 60)
    print("🧹 PRUNING WORKTREES")
    print("=" * 60)

    print("[1] Running git worktree prune...")
    if dry_run:
        code, out, _ = run_cmd("git worktree prune -v -n")
    else:
        code, out, _ = run_cmd("git worktree prune -v")
    if out:
        print(out)
    else:
        print("    No dead worktree records to prune.")

    # Check remaining
    code, wt_out, _ = run_cmd("git worktree list")
    print(f"\n[2] Remaining Worktrees:\n{wt_out}")


def cmd_prune_branches(dry_run=False):
    """Delete local branches that are already merged into origin/main."""
    print("=" * 60)
    print("✂️  PRUNING MERGED LOCAL BRANCHES")
    print("=" * 60)

    code, merged_out, _ = run_cmd("git branch --merged origin/main")
    if code != 0:
        print("Error checking merged branches against origin/main")
        return

    merged_branches = [
        b.strip()
        for b in merged_out.splitlines()
        if b.strip() and not b.startswith("*") and b.strip() not in ("main", "master")
    ]

    if not merged_branches:
        print("[✓] No merged branches to delete.")
        return

    print(f"Found {len(merged_branches)} merged branch(es) ready for safe deletion:")
    for b in merged_branches:
        if dry_run:
            print(f"  [DRY-RUN] git branch -d {b}")
        else:
            del_code, del_out, del_err = run_cmd(f"git branch -d '{b}'")
            if del_code == 0:
                print(f"  [DELETED] {b}")
            else:
                print(f"  [FAILED] {b}: {del_err or del_out}")


def cmd_check_gitignore(fix=False):
    """Audit .gitignore for essential zero-slop & security patterns."""
    print("=" * 60)
    print("🛡️  AUDITING .gitignore HYGIENE")
    print("=" * 60)

    essential_patterns = [
        # Credentials & Envs
        ".env",
        ".env.*",
        "*.pem",
        "*.key",
        # Local agent states & vault
        ".agents/",
        ".fable/",
        "agent-kernel/env-vault/",
        # Worktrees & wave temporary directories
        "*worktrees/",
        "*.wave.*",
        "coordinator.*/",
        # Build & caches
        "node_modules/",
        "dist/",
        "target/",
        "__pycache__/",
        "*.pyc",
        # OS artifacts
        ".DS_Store",
    ]

    gitignore_path = Path(".gitignore")
    if not gitignore_path.exists():
        print("[!] No .gitignore file found in current directory.")
        existing = set()
    else:
        existing = set(gitignore_path.read_text(encoding="utf-8").splitlines())

    missing = []
    for pat in essential_patterns:
        # Check direct match or wildcard presence
        if pat not in existing and not any(pat in line for line in existing):
            missing.append(pat)

    if not missing:
        print("[✓] .gitignore contains all essential security and hygiene rules.")
    else:
        print(f"[!] Found {len(missing)} missing hygiene/security pattern(s):")
        for m in missing:
            print(f"    - {m}")

        if fix:
            with open(".gitignore", "a", encoding="utf-8") as f:
                f.write("\n# Anti-Slop & Environment Hygiene Guardrails\n")
                for m in missing:
                    f.write(f"{m}\n")
            print("[✓] Appended missing patterns to .gitignore successfully.")
        else:
            print("\nTip: Pass --fix to append missing patterns automatically.")


def cmd_test():
    """Detect and execute local test suites."""
    print("=" * 60)
    print("🧪 PRE-PUSH TEST EXECUTION")
    print("=" * 60)

    # 1. Python unittests
    if Path("tests").is_dir():
        print("\n[1] Running Python Unit Tests...")
        code, out, err = run_cmd("python3 -m unittest discover -s tests -v")
        if code == 0:
            print("    [✓] Python tests PASSED")
        else:
            print(f"    [✗] Python tests FAILED:\n{err or out}")

    # 2. Rust tests
    if Path("services/anti-slop-rust/Cargo.toml").exists():
        print("\n[2] Running Rust Tests...")
        code, out, err = run_cmd("cargo test --manifest-path services/anti-slop-rust/Cargo.toml --all-targets --locked")
        if code == 0:
            print("    [✓] Rust tests PASSED")
        else:
            print(f"    [✗] Rust tests FAILED:\n{err or out}")

    # 3. Go tests
    if Path("services/toil-guard-go/go.mod").exists():
        print("\n[3] Running Go Tests...")
        code, out, err = run_cmd("cd services/toil-guard-go && go test -race ./...")
        if code == 0:
            print("    [✓] Go tests PASSED")
        else:
            print(f"    [✗] Go tests FAILED:\n{err or out}")

    # 4. Diff & SRE Guards
    if Path("scripts/diff_guard.py").exists():
        print("\n[4] Running Diff & SRE Guards...")
        code1, _, _ = run_cmd("python3 scripts/diff_guard.py --base HEAD")
        code2, _, _ = run_cmd("python3 scripts/sre_guard.py --base HEAD")
        if code1 == 0 and code2 == 0:
            print("    [✓] Diff & SRE guards PASSED")
        else:
            print("    [!] Diff / SRE guards reported review items")


def cmd_triage_prs():
    """List open PRs and check bot comments and review statuses."""
    print("=" * 60)
    print("🤖 PR BOT COMMENTS & CI TRIAGE")
    print("=" * 60)

    code, out, _ = run_cmd("gh pr list --state open --json number,title,headRefName,mergeable")
    if code != 0:
        print("[!] gh CLI not available or failed to fetch PRs.")
        return

    try:
        prs = json.loads(out)
    except Exception:
        print(out)
        return

    if not prs:
        print("[✓] No open pull requests found.")
        return

    print(f"Found {len(prs)} open PR(s):")
    for pr in prs:
        num = pr.get("number")
        title = pr.get("title")
        mergeable = pr.get("mergeable", "UNKNOWN")
        print(f"\n• PR #{num}: {title} [{mergeable}]")

        # Fetch recent comments
        code_c, comments_json, _ = run_cmd(f"gh pr view {num} --json comments")
        if code_c == 0:
            try:
                c_data = json.loads(comments_json)
                comments = c_data.get("comments", [])
                bot_comments = [
                    c for c in comments
                    if any(bot in c.get("author", {}).get("login", "").lower()
                           for bot in ["coderabbit", "woden", "sonar", "dependabot", "github-actions"])
                ]
                print(f"  Bot Comments ({len(bot_comments)}):")
                for bc in bot_comments[-3:]:  # show latest 3
                    author = bc.get("author", {}).get("login")
                    body_preview = bc.get("body", "").splitlines()
                    preview_line = body_preview[0] if body_preview else ""
                    print(f"    - @{author}: {preview_line[:80]}")
            except Exception:
                pass


def main():
    parser = argparse.ArgumentParser(
        description="Repository Cleanup, Sync & Release Workflow Automation"
    )
    parser.add_argument("action", nargs="?", default="all",
                        choices=["status", "prune-worktrees", "prune-branches",
                                 "check-gitignore", "test", "triage-prs", "all"],
                        help="Action to perform (default: all)")
    parser.add_argument("--dry-run", action="store_true", help="Simulate deletions without executing")
    parser.add_argument("--fix", action="store_true", help="Apply fixes automatically (e.g. gitignore)")

    args = parser.parse_args()

    if args.action == "status":
        cmd_status()
    elif args.action == "prune-worktrees":
        cmd_prune_worktrees(dry_run=args.dry_run)
    elif args.action == "prune-branches":
        cmd_prune_branches(dry_run=args.dry_run)
    elif args.action == "check-gitignore":
        cmd_check_gitignore(fix=args.fix)
    elif args.action == "test":
        cmd_test()
    elif args.action == "triage-prs":
        cmd_triage_prs()
    elif args.action == "all":
        cmd_status()
        print("\n")
        cmd_check_gitignore(fix=args.fix)
        print("\n")
        cmd_prune_worktrees(dry_run=args.dry_run)
        print("\n")
        cmd_prune_branches(dry_run=args.dry_run)
        print("\n")
        cmd_triage_prs()


if __name__ == "__main__":
    main()
