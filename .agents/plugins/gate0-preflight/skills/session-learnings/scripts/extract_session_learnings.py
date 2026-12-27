#!/usr/bin/env python3
"""
extract_session_learnings.py - Automated Failure Lessons & Session Learnings Auditor and Scaffolder.
Enforces the 14-section canonical schema, updates lessons-index.md, and audits AGENTS.md rule alignment.
"""

import argparse
import os
import re
import sys
from pathlib import Path

REQUIRED_SECTIONS = [
    "Context",
    "What happened",
    "Observable symptom",
    "Impact",
    "Incorrect assumption",
    "Root cause",
    "Why the architecture allowed it",
    "Fix",
    "Verification",
    "Prevention rule",
    "Reusable lesson",
    "Related code",
    "Related tests",
    "Status",
]

LESSON_TEMPLATE = """# Failure Lesson: {title}

## Context
{context}

## What happened
{what_happened}

## Observable symptom
{symptom}

## Impact
{impact}

## Incorrect assumption
{assumption}

## Root cause
**Confirmed**. {root_cause}

## Why the architecture allowed it
{architecture_gap}

## Fix
{fix}

## Verification
```bash
{verification}
```

## Prevention rule
- **Rule**: "{prevention_rule}"
- **Enforcement Level**: Mandated in `AGENTS.md` and enforced via automated test or hook.

## Reusable lesson
{reusable_lesson}

## Related code
- `{related_code}`

## Related tests
- `{related_tests}`

## Status
Resolved
"""


def cmd_audit(base_dir="Failure-lessons", agents_file="AGENTS.md"):
    """Audit existing failure lessons for canonical compliance and AGENTS.md references."""
    print("=" * 60)
    print("🔍 AUDITING FAILURE LESSONS & SESSION LEARNINGS")
    print("=" * 60)

    lessons_path = Path(base_dir)
    if not lessons_path.exists():
        print(f"[!] Directory '{base_dir}' does not exist.")
        return 1

    md_files = [f for f in lessons_path.glob("*.md") if f.name not in ("README.md", "lessons-index.md", "testing-and-verification.md")]
    print(f"[•] Found {len(md_files)} topic failure lesson(s) in '{base_dir}/':\n")

    agents_content = Path(agents_file).read_text(encoding="utf-8") if Path(agents_file).exists() else ""

    total_issues = 0
    for f in md_files:
        content = f.read_text(encoding="utf-8")
        headers = re.findall(r"^##\s+(.+)$", content, re.MULTILINE)
        headers_set = set(h.strip() for h in headers)

        missing_sections = [s for s in REQUIRED_SECTIONS if s not in headers_set]
        ref_in_agents = f.name in agents_content

        print(f"📄 {f.name}:")
        if missing_sections:
            print(f"   ⚠️  Missing {len(missing_sections)} required section(s): {', '.join(missing_sections)}")
            total_issues += 1
        else:
            print("   [✓] All 14 canonical sections present.")

        if ref_in_agents:
            print("   [✓] Referenced in AGENTS.md.")
        else:
            print(f"   ⚠️  Not referenced in '{agents_file}'! Add brief invariant rule.")
            total_issues += 1
        print()

    # Check lessons-index.md
    index_file = lessons_path / "lessons-index.md"
    if not index_file.exists():
        print("[!] Missing 'Failure-lessons/lessons-index.md' central registry.")
        total_issues += 1
    else:
        index_content = index_file.read_text(encoding="utf-8")
        for f in md_files:
            if f.name not in index_content:
                print(f"[!] Lesson '{f.name}' is missing from lessons-index.md table!")
                total_issues += 1

    print("=" * 60)
    if total_issues == 0:
        print("🎉 AUDIT PASSED: All failure lessons comply with the canonical schema.")
        return 0
    else:
        print(f"⚠️  AUDIT FLAGGED {total_issues} issue(s) to resolve.")
        return 1


def cmd_scaffold(slug, title, base_dir="Failure-lessons"):
    """Scaffold a new 14-section failure lesson."""
    lessons_path = Path(base_dir)
    lessons_path.mkdir(parents=True, exist_ok=True)

    filename = slug if slug.endswith(".md") else f"{slug}.md"
    target_path = lessons_path / filename

    if target_path.exists():
        print(f"[!] Error: File '{target_path}' already exists.")
        return 1

    content = LESSON_TEMPLATE.format(
        title=title,
        context="[Describe the environment and context where the failure occurred]",
        what_happened="[Factual step-by-step description of what took place]",
        symptom="[Observable symptom, error message, or user alert]",
        impact="[Why this failure mattered - data integrity, silent bypass, broken build]",
        assumption="[What incorrect assumption was made by the model or architecture]",
        root_cause="[Explain the technical underlying mechanism with proof]",
        architecture_gap="[Why the system architecture permitted this failure]",
        fix="[Architectural and code-level resolution]",
        verification="python3 -m unittest discover -s tests -v",
        prevention_rule="[Concise rule to prevent recurrence]",
        reusable_lesson="[Where else this lesson applies]",
        related_code="path/to/relevant/file.py",
        related_tests="tests/test_relevant.py",
    )

    target_path.write_text(content, encoding="utf-8")
    print(f"[✓] Scaffolded canonical 14-section failure lesson: {target_path}")
    print(f"👉 Next steps: fill in details, update '{base_dir}/lessons-index.md', and add brief rule to AGENTS.md.")
    return 0


def main():
    parser = argparse.ArgumentParser(description="Session Learnings & Failure Lessons Automation")
    parser.add_argument("action", nargs="?", default="audit", choices=["audit", "scaffold"], help="Action to run")
    parser.add_argument("--slug", help="Slug for new lesson filename (e.g. lifecycle-timing)")
    parser.add_argument("--title", help="Descriptive title for new lesson")
    parser.add_argument("--dir", default="Failure-lessons", help="Path to Failure-lessons directory")
    parser.add_argument("--agents", default="AGENTS.md", help="Path to AGENTS.md file")

    args = parser.parse_args()

    if args.action == "audit":
        sys.exit(cmd_audit(args.dir, args.agents))
    elif args.action == "scaffold":
        if not args.slug or not args.title:
            print("Error: --slug and --title are required for scaffolding a new lesson.")
            sys.exit(1)
        sys.exit(cmd_scaffold(args.slug, args.title, args.dir))


if __name__ == "__main__":
    main()
