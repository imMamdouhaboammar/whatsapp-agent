#!/usr/bin/env python3
"""
provision_capability.py - On-Demand JIT Capability Provisioner for Gate 0 Preflight.
Dynamically resolves, symlinks, or vendors plugins and skills from the global repository/vault
into a target project workspace on demand when a matching intent is detected.
"""

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

# Search directories for global plugins
GLOBAL_PLUGIN_SEARCH_PATHS = [
    Path("/Users/mamdouhaboammar/.gemini/config/plugins-vault"),
    Path("/Users/mamdouhaboammar/plugins"),
    Path("/Users/mamdouhaboammar/Documents/anti-slop-engineering"),
    Path("/Users/mamdouhaboammar/Documents/M-Research"),
    Path("/Users/mamdouhaboammar/.agent-kernel/plugins"),
    Path.home() / ".gemini" / "config" / "plugins",
    Path.home() / ".agents" / "plugins",
]

# Search directories for global skills
GLOBAL_SKILL_SEARCH_PATHS = [
    Path("/Users/mamdouhaboammar/plugins/gate0-preflight/skills"),
    Path("/Users/mamdouhaboammar/.agents/skills"),
    Path("/Users/mamdouhaboammar/.gemini/config/skills"),
    Path("/Users/mamdouhaboammar/.gemini/antigravity/builtin/skills"),
    Path("/Users/mamdouhaboammar/Documents/anti-slop-engineering/.agents/skills"),
]

CATALOG_PATH = Path("/Users/mamdouhaboammar/plugins/gate0-preflight/catalog.json")


def load_catalog() -> dict:
    """Load the master catalog from catalog.json or fallback to inline dictionary."""
    if CATALOG_PATH.exists():
        try:
            with open(CATALOG_PATH, "r", encoding="utf-8") as f:
                data = json.load(f)
                return data.get("domains", {})
        except Exception:
            pass
    return {}


DOMAIN_CATALOG = load_catalog()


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


def find_plugin_source(plugin_name: str) -> Path:
    """Locate plugin source directory across global search paths."""
    for base in GLOBAL_PLUGIN_SEARCH_PATHS:
        candidate = base / plugin_name
        if candidate.exists() and (candidate / "plugin.json").exists():
            return candidate.resolve()
        # Some plugins might not have plugin.json at root or might be symlinked
        if candidate.exists() and (candidate.is_dir() or candidate.is_symlink()):
            return candidate.resolve()
        # Check subdirectories like plugins/<name>
        sub_candidate = base / plugin_name / "plugins" / plugin_name
        if sub_candidate.exists() and (sub_candidate.is_dir() or sub_candidate.is_symlink()):
            return sub_candidate.resolve()
    return None


def find_skill_source(skill_name: str) -> Path:
    """Locate skill source directory across global search paths."""
    for base in GLOBAL_SKILL_SEARCH_PATHS:
        candidate = base / skill_name
        if candidate.exists() and (candidate / "SKILL.md").exists():
            return candidate.resolve()
        if candidate.exists() and candidate.is_file() and candidate.name == "SKILL.md":
            return candidate.parent.resolve()
    return None


def provision_plugin(project_root: Path, plugin_name: str, mode: str, force: bool) -> dict:
    """Link or vendor a plugin and its skills/agents into the project."""
    plugin_src = find_plugin_source(plugin_name)
    if not plugin_src:
        return {
            "plugin": plugin_name,
            "status": "not_found",
            "error": f"Plugin '{plugin_name}' not found across global search paths.",
        }

    plugins_dir = project_root / ".agents" / "plugins"
    skills_dir = project_root / ".agents" / "skills"
    agents_dir = project_root / ".agents" / "agents"

    plugins_dir.mkdir(parents=True, exist_ok=True)
    skills_dir.mkdir(parents=True, exist_ok=True)
    agents_dir.mkdir(parents=True, exist_ok=True)

    dest_plugin = plugins_dir / plugin_name
    plugin_action = "skipped"

    if dest_plugin.exists() or dest_plugin.is_symlink():
        if not force:
            plugin_action = "already_present"
        else:
            if dest_plugin.is_symlink() or dest_plugin.is_file():
                dest_plugin.unlink()
            else:
                shutil.rmtree(dest_plugin)

    if plugin_action != "already_present":
        if mode == "symlink":
            try:
                rel_path = os.path.relpath(plugin_src, plugins_dir)
                dest_plugin.symlink_to(rel_path, target_is_directory=True)
                plugin_action = "symlinked"
            except Exception:
                dest_plugin.symlink_to(plugin_src, target_is_directory=True)
                plugin_action = "abs_symlinked"
        else:
            shutil.copytree(
                plugin_src,
                dest_plugin,
                ignore=shutil.ignore_patterns(".git", "__pycache__", ".DS_Store", "node_modules"),
            )
            plugin_action = "vendored"

    # Link skills exposed by the plugin
    skills_linked = []
    plugin_skills_dir = plugin_src / "skills"
    if plugin_skills_dir.exists() and plugin_skills_dir.is_dir():
        for skill_entry in plugin_skills_dir.iterdir():
            if skill_entry.is_dir() and (skill_entry / "SKILL.md").exists():
                skill_link = skills_dir / skill_entry.name
                if not skill_link.exists() and not skill_link.is_symlink():
                    try:
                        rel_skill = os.path.relpath(skill_entry, skills_dir)
                        skill_link.symlink_to(rel_skill, target_is_directory=True)
                        skills_linked.append(f"{skill_entry.name} (linked)")
                    except Exception:
                        skill_link.symlink_to(skill_entry.resolve(), target_is_directory=True)
                        skills_linked.append(f"{skill_entry.name} (abs_linked)")
                else:
                    skills_linked.append(f"{skill_entry.name} (present)")

    # Link subagents exposed by the plugin
    agents_linked = []
    plugin_agents_dir = plugin_src / "agents"
    if plugin_agents_dir.exists() and plugin_agents_dir.is_dir():
        for agent_entry in plugin_agents_dir.iterdir():
            if agent_entry.is_dir() and (agent_entry / "agent.md").exists():
                agent_link = agents_dir / agent_entry.name
                if not agent_link.exists() and not agent_link.is_symlink():
                    try:
                        rel_agent = os.path.relpath(agent_entry, agents_dir)
                        agent_link.symlink_to(rel_agent, target_is_directory=True)
                        agents_linked.append(f"{agent_entry.name} (linked)")
                    except Exception:
                        agent_link.symlink_to(agent_entry.resolve(), target_is_directory=True)
                        agents_linked.append(f"{agent_entry.name} (abs_linked)")
                else:
                    agents_linked.append(f"{agent_entry.name} (present)")

    return {
        "plugin": plugin_name,
        "source": str(plugin_src),
        "destination": str(dest_plugin),
        "action": plugin_action,
        "skills_linked": skills_linked,
        "agents_linked": agents_linked,
        "status": "ok",
    }


def provision_skill(project_root: Path, skill_name: str, mode: str, force: bool) -> dict:
    """Link or vendor an individual skill into the project's .agents/skills/ directory."""
    skill_src = find_skill_source(skill_name)
    if not skill_src:
        return {
            "skill": skill_name,
            "status": "not_found",
            "error": f"Skill '{skill_name}' not found across global search paths.",
        }

    skills_dir = project_root / ".agents" / "skills"
    skills_dir.mkdir(parents=True, exist_ok=True)
    dest_skill = skills_dir / skill_name
    action = "skipped"

    if dest_skill.exists() or dest_skill.is_symlink():
        if not force:
            action = "already_present"
        else:
            if dest_skill.is_symlink() or dest_skill.is_file():
                dest_skill.unlink()
            else:
                shutil.rmtree(dest_skill)

    if action != "already_present":
        if mode == "symlink":
            try:
                rel_path = os.path.relpath(skill_src, skills_dir)
                dest_skill.symlink_to(rel_path, target_is_directory=True)
                action = "symlinked"
            except Exception:
                dest_skill.symlink_to(skill_src, target_is_directory=True)
                action = "abs_symlinked"
        else:
            shutil.copytree(
                skill_src,
                dest_skill,
                ignore=shutil.ignore_patterns(".git", "__pycache__", ".DS_Store"),
            )
            action = "vendored"

    return {
        "skill": skill_name,
        "source": str(skill_src),
        "destination": str(dest_skill),
        "action": action,
        "status": "ok",
    }


def provision_domain(project_root: Path, domain_key: str, mode: str, force: bool) -> dict:
    """Provision all plugins and standalone skills associated with an engineering domain."""
    catalog = load_catalog()
    if domain_key not in catalog:
        return {
            "domain": domain_key,
            "status": "error",
            "error": f"Unknown domain '{domain_key}'. Available: {', '.join(catalog.keys())}",
        }

    domain_info = catalog[domain_key]
    plugin_results = []
    skill_results = []

    # Provision plugins
    for plugin_name in domain_info.get("plugins", []):
        res = provision_plugin(project_root, plugin_name, mode, force)
        plugin_results.append(res)

    # Provision standalone skills
    for skill_name in domain_info.get("skills", []):
        # Check if already provided by one of the provisioned plugins
        already_handled = False
        for p_res in plugin_results:
            if p_res.get("skills_linked") and any(skill_name in s for s in p_res["skills_linked"]):
                already_handled = True
                break
        if not already_handled:
            s_res = provision_skill(project_root, skill_name, mode, force)
            skill_results.append(s_res)

    return {
        "domain": domain_key,
        "name": domain_info["name"],
        "category": domain_info.get("category", "General"),
        "description": domain_info["description"],
        "plugins_provisioned": plugin_results,
        "skills_provisioned": skill_results,
        "mcps_available": domain_info.get("mcps", []),
        "clis_available": domain_info.get("clis", []),
        "directive": domain_info.get("directive", ""),
        "status": "ok",
    }


def detect_domain_from_prompt(prompt: str) -> str:
    """Analyze natural language prompt and return the best matching domain key."""
    catalog = load_catalog()
    for key, info in catalog.items():
        if re.search(info["match_regex"], prompt, re.IGNORECASE):
            return key
    return None


def main():
    parser = argparse.ArgumentParser(
        description="Gate 0 JIT Dynamic Capability Provisioner & Catalog Manager",
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    catalog = load_catalog()
    parser.add_argument(
        "target",
        nargs="?",
        default=".",
        help="Target project directory (default: current directory)",
    )
    parser.add_argument(
        "--domain",
        "-d",
        choices=list(catalog.keys()),
        help="Engineering domain key to provision",
    )
    parser.add_argument(
        "--plugin",
        "-p",
        action="append",
        help="Specific plugin name(s) to provision",
    )
    parser.add_argument(
        "--skill",
        "-s",
        action="append",
        help="Specific skill name(s) to provision",
    )
    parser.add_argument(
        "--prompt",
        help="Natural language prompt to infer domain from automatically",
    )
    parser.add_argument(
        "--mode",
        choices=["symlink", "vendor"],
        default="symlink",
        help="Provisioning mode: 'symlink' (recommended) or 'vendor'. Default: symlink",
    )
    parser.add_argument(
        "--force",
        "-f",
        action="store_true",
        help="Overwrite existing links or directories",
    )
    parser.add_argument(
        "--json",
        action="store_true",
        help="Output structured JSON format",
    )
    parser.add_argument(
        "--list-domains",
        action="store_true",
        help="List available engineering domains and their bundled capabilities",
    )

    args = parser.parse_args()

    if args.list_domains:
        if args.json:
            print(json.dumps(catalog, indent=2))
        else:
            print("=" * 70)
            print("📦 GATE 0 MASTER CAPABILITY CATALOG (PLUGINS, SKILLS, MCPS, CLIS)")
            print("=" * 70)
            for k, v in catalog.items():
                print(f"🔑 Key:         {k}")
                print(f"📛 Name:        {v['name']} [{v.get('category', '')}]")
                if v.get("plugins"):
                    print(f"🧩 Plugins:     {', '.join(v['plugins'])}")
                if v.get("skills"):
                    print(f"🛠️  Skills:      {', '.join(v['skills'][:6])}{'...' if len(v['skills']) > 6 else ''}")
                if v.get("mcps"):
                    print(f"🔌 MCPs:        {', '.join(v['mcps'])}")
                if v.get("clis"):
                    print(f"💻 CLIs:        {', '.join(v['clis'])}")
                print(f"📝 Description: {v['description']}\n")
        return 0

    target_path = Path(args.target).resolve()
    project_root = resolve_project_root(target_path)

    domain = args.domain
    if not domain and args.prompt:
        domain = detect_domain_from_prompt(args.prompt)

    results = {
        "project_root": str(project_root),
        "mode": args.mode,
        "provisions": [],
    }

    if domain:
        res = provision_domain(project_root, domain, args.mode, args.force)
        results["provisions"].append(res)
    elif args.plugin:
        for p in args.plugin:
            res = provision_plugin(project_root, p, args.mode, args.force)
            results["provisions"].append(res)
    elif args.skill:
        for s in args.skill:
            res = provision_skill(project_root, s, args.mode, args.force)
            results["provisions"].append(res)
    else:
        print("Error: Specify --domain, --plugin, --skill, or --prompt to provision capabilities.")
        parser.print_help()
        return 1

    if args.json:
        print(json.dumps(results, indent=2))
        return 0

    print("=" * 70)
    print("⚡ GATE 0 JIT CAPABILITY PROVISIONING COMPLETE")
    print("=" * 70)
    print(f"📁 Project: {results['project_root']}")
    for prov in results["provisions"]:
        if "domain" in prov:
            print(f"🎯 Domain:  {prov['name']} [{prov.get('category', '')}] ({prov['domain']})")
            for p in prov.get("plugins_provisioned", []):
                print(f"   🧩 Plugin: {p['plugin']} -> {p['action']}")
                if p.get("skills_linked"):
                    print(f"      🛠️  Skills: {', '.join(p['skills_linked'])}")
            for s in prov.get("skills_provisioned", []):
                print(f"   🛠️  Skill:  {s['skill']} -> {s['action']}")
            if prov.get("mcps_available"):
                print(f"   🔌 MCPs:   {', '.join(prov['mcps_available'])}")
            if prov.get("clis_available"):
                print(f"   💻 CLIs:   {', '.join(prov['clis_available'])}")
        elif "plugin" in prov:
            print(f"🧩 Plugin: {prov['plugin']} -> {prov['action']}")
            if prov.get("skills_linked"):
                print(f"   🛠️  Skills: {', '.join(prov['skills_linked'])}")
        elif "skill" in prov:
            print(f"🛠️  Skill: {prov['skill']} -> {prov['action']}")
    print("=" * 70)
    print("🎉 Capabilities are armed and ready in .agents/plugins/ and .agents/skills/!")
    return 0


if __name__ == "__main__":
    sys.exit(main())
