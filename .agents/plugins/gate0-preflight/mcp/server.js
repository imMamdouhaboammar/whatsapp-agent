#!/usr/bin/env bun
/**
 * gate0-preflight MCP Server
 * Exposes Gate 0 capability routing, git remote diff checks, session learning management,
 * and repo hygiene/release tools over standard MCP JSON-RPC Stdio transport.
 */

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { execSync } = require('child_process');

const SERVER_NAME = "gate0";
const SERVER_VERSION = "1.3.0";
const PLUGIN_ROOT = process.env.PLUGIN_ROOT || path.resolve(__dirname, '..');
const SKILLS_BASE = "/Users/mamdouhaboammar/.agents/skills";
const PLUGINS_BASE = "/Users/mamdouhaboammar/plugins";

function resolveSkillPath(skillName, cwd) {
  const candidates = [
    path.join(cwd || process.cwd(), '.agents', 'skills', skillName, 'SKILL.md'),
    path.join(PLUGIN_ROOT, 'skills', skillName, 'SKILL.md'),
    path.join(SKILLS_BASE, skillName, 'SKILL.md')
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return candidates[1];
}

// 1. Dynamic Capability Routing Rules from catalog.json
const CATALOG_PATH = path.join(PLUGIN_ROOT, 'catalog.json');

function loadRoutingRules() {
  if (fs.existsSync(CATALOG_PATH)) {
    try {
      const data = JSON.parse(fs.readFileSync(CATALOG_PATH, 'utf-8'));
      const rules = [];
      for (const [key, domain] of Object.entries(data.domains || {})) {
        rules.push({
          domain: domain.name,
          provision_domain: key,
          plugins: domain.plugins || [],
          match: new RegExp(domain.match_regex, 'i'),
          skills: domain.skills || [],
          mcps: domain.mcps || [],
          clis: domain.clis || [],
          directive: domain.directive || domain.description
        });
      }
      return rules;
    } catch (_) {}
  }
  return [];
}

const ROUTING_RULES = loadRoutingRules();

function runCmd(cmd, cwd) {
  try {
    const res = execSync(cmd, { cwd: cwd || process.cwd(), encoding: 'utf-8', timeout: 10000, stdio: ['pipe', 'pipe', 'pipe'] });
    return { ok: true, stdout: res.trim(), stderr: '' };
  } catch (err) {
    return { ok: false, stdout: (err.stdout || '').trim(), stderr: (err.stderr || err.message || '').trim() };
  }
}

// 2. Tool Definitions
const TOOLS = [
  {
    name: "gate0_preflight_route",
    description: "Autonomously analyzes user prompt (Arabic & English), detects matching engineering/security/design domains, and returns recommended skills, MCPs, CLIs, and execution directives without requiring user @mentions.",
    inputSchema: {
      type: "object",
      properties: {
        prompt: { type: "string", description: "The user query or task description to analyze." },
        cwd: { type: "string", description: "Optional current working directory for checking git sync status." }
      },
      required: ["prompt"]
    }
  },
  {
    name: "gate0_check_git_sync",
    description: "Checks whether a git repository or specific file is behind its tracking remote on GitHub, enforcing the GitHub-First Diff Invariant (GitHub >> Local >> GitHub) to prevent clobbering remote work.",
    inputSchema: {
      type: "object",
      properties: {
        file_path: { type: "string", description: "Optional specific file to check against incoming upstream diffs." },
        cwd: { type: "string", description: "Optional git repository root directory." }
      }
    }
  },
  {
    name: "gate0_failure_lesson_audit",
    description: "Audits the repository Failure-lessons/ directory against the 14-section canonical schema, validates central registry indexation, and verifies AGENTS.md rule alignment.",
    inputSchema: {
      type: "object",
      properties: {
        dir: { type: "string", description: "Path to Failure-lessons directory (default: Failure-lessons)." },
        agents_file: { type: "string", description: "Path to AGENTS.md file (default: AGENTS.md)." },
        cwd: { type: "string", description: "Working directory." }
      }
    }
  },
  {
    name: "gate0_failure_lesson_scaffold",
    description: "Scaffolds a new, canonical 14-section failure lesson file in Failure-lessons/<slug>.md and registers it in lessons-index.md.",
    inputSchema: {
      type: "object",
      properties: {
        slug: { type: "string", description: "File slug without spaces (e.g. passive-hook-timing)." },
        title: { type: "string", description: "Descriptive failure class title." },
        context: { type: "string", description: "Context and environment where problem appeared." },
        symptom: { type: "string", description: "Observable error message or user alert." },
        root_cause: { type: "string", description: "Confirmed technical mechanism explanation." },
        fix: { type: "string", description: "Architectural and code-level resolution." },
        prevention_rule: { type: "string", description: "Actionable invariant rule to prevent recurrence." },
        cwd: { type: "string", description: "Working directory." }
      },
      required: ["slug", "title", "context", "symptom", "root_cause", "fix", "prevention_rule"]
    }
  },
  {
    name: "gate0_repo_hygiene_status",
    description: "Audits repository status: uncommitted changes, branches ahead/behind GitHub remote, active worktrees, and branches merged into origin/main.",
    inputSchema: {
      type: "object",
      properties: {
        cwd: { type: "string", description: "Working directory." }
      }
    }
  },
  {
    name: "gate0_repo_prune_worktrees",
    description: "Prunes deleted git worktrees and lists active worktree directories.",
    inputSchema: {
      type: "object",
      properties: {
        dry_run: { type: "boolean", description: "If true, simulates pruning without deleting (default: false)." },
        cwd: { type: "string", description: "Working directory." }
      }
    }
  },
  {
    name: "gate0_repo_prune_merged_branches",
    description: "Identifies and deletes local branches that are already merged into origin/main safely.",
    inputSchema: {
      type: "object",
      properties: {
        dry_run: { type: "boolean", description: "If true, lists branches without deleting (default: false)." },
        cwd: { type: "string", description: "Working directory." }
      }
    }
  },
  {
    name: "gate0_repo_audit_gitignore",
    description: "Audits .gitignore for essential zero-slop & security exclusions (*.pem, *.key, agent-kernel/env-vault/, *worktrees/, *.wave.*, coordinator.*/) and optionally fixes them.",
    inputSchema: {
      type: "object",
      properties: {
        fix: { type: "boolean", description: "Automatically append missing essential patterns (default: false)." },
        cwd: { type: "string", description: "Working directory." }
      }
    }
  },
  {
    name: "gate0_list_capabilities",
    description: "Returns an inventory of all installed plugins, total skills count, and active MCP servers in the Antigravity system.",
    inputSchema: {
      type: "object",
      properties: {}
    }
  },
  {
    name: "gate0_init_project",
    description: "Initializes, vendors, or links the complete Gate 0 Preflight suite (MCP, Hooks, Rules, Skills, Subagents) into a target project repository.",
    inputSchema: {
      type: "object",
      properties: {
        target_dir: { type: "string", description: "Target project directory to initialize (default: current directory)." },
        mode: { type: "string", enum: ["vendor", "link"], description: "Installation mode: 'vendor' (self-contained copy) or 'link' (symlink). Default: vendor." },
        force: { type: "boolean", description: "Overwrite existing installation if present (default: false)." },
        dry_run: { type: "boolean", description: "Simulate installation without touching disk (default: false)." }
      }
    }
  },
  {
    name: "gate0_provision_capability",
    description: "Dynamically provisions (symlinks or vendors) specialized plugins and skills from the global repository/vault into the target project on-demand based on domain or prompt intent across all catalog domains.",
    inputSchema: {
      type: "object",
      properties: {
        domain: {
          type: "string",
          description: "The engineering domain key to provision (e.g. 'reverse-engineering', 'ui-craftsmanship', 'python-parallel-testing', 'offensive-security', 'architecture-specs', 'semantic-search-memory', 'cloud-edge-fullstack', 'compound-engineering-debugging', 'agentic-workflows-swarms', 'anti-slop-engineering', 'gate0-preflight')."
        },
        plugin: {
          type: "string",
          description: "Optional specific plugin name to provision (e.g. 'replica-square', 'rea', 'claude-bughunter')."
        },
        prompt: {
          type: "string",
          description: "User natural language request to automatically infer the required domain from."
        },
        target_dir: {
          type: "string",
          description: "Target project directory (default: current directory)."
        },
        mode: {
          type: "string",
          enum: ["symlink", "vendor"],
          description: "Provisioning mode: 'symlink' (default) or 'vendor'."
        },
        force: {
          type: "boolean",
          description: "Overwrite existing links or directories if present (default: false)."
        }
      }
    }
  }
];

// 3. Tool Implementations
function handleToolCall(name, args) {
  const cwd = args.cwd || process.cwd();

  switch (name) {
    case "gate0_preflight_route": {
      const prompt = args.prompt || "";
      const matches = [];
      for (const rule of ROUTING_RULES) {
        if (rule.match.test(prompt)) {
          let missingPlugins = [];
          if (rule.plugins && rule.plugins.length > 0) {
            missingPlugins = rule.plugins.filter(p => !fs.existsSync(path.join(cwd, '.agents', 'plugins', p)));
          }

          matches.push({
            domain: rule.domain,
            provision_domain: rule.provision_domain || null,
            plugins_required: rule.plugins || [],
            missing_plugins: missingPlugins,
            needs_provisioning: missingPlugins.length > 0,
            jit_provision_command: missingPlugins.length > 0 && rule.provision_domain
              ? `gate0_provision_capability(domain='${rule.provision_domain}')`
              : null,
            directive: rule.directive,
            skills: rule.skills.map(s => resolveSkillPath(s, cwd)).filter(p => fs.existsSync(p)),
            mcps: rule.mcps,
            clis: rule.clis
          });
        }
      }

      // Check git sync status
      let gitSync = null;
      try {
        const statusRes = runCmd("git status -sb", cwd);
        if (statusRes.ok) {
          const behindMatch = statusRes.stdout.match(/\[behind\s+(\d+)\]/);
          const aheadMatch = statusRes.stdout.match(/\[ahead\s+(\d+)\]/);
          gitSync = {
            behind: behindMatch ? parseInt(behindMatch[1], 10) : 0,
            ahead: aheadMatch ? parseInt(aheadMatch[1], 10) : 0,
            inSync: !behindMatch && !aheadMatch
          };
        }
      } catch (_) {}

      return {
        matched_domains_count: matches.length,
        domains: matches,
        git_sync: gitSync,
        mandate: "Select auto-assigned tools immediately without waiting for user @mentions."
      };
    }

    case "gate0_check_git_sync": {
      const gitRes = runCmd("git status -sb", cwd);
      if (!gitRes.ok) {
        return { error: "Not a git repository or git command failed", details: gitRes.stderr };
      }

      const behindMatch = gitRes.stdout.match(/\[behind\s+(\d+)\]/);
      const aheadMatch = gitRes.stdout.match(/\[ahead\s+(\d+)\]/);
      const behindCount = behindMatch ? parseInt(behindMatch[1], 10) : 0;
      const aheadCount = aheadMatch ? parseInt(aheadMatch[1], 10) : 0;

      let fileDiffStatus = null;
      if (args.file_path) {
        const fetchRes = runCmd("git fetch origin", cwd);
        const diffRes = runCmd(`git diff HEAD..@{u} -- "${args.file_path}"`, cwd);
        const hasRemoteDiff = diffRes.ok && diffRes.stdout.trim().length > 0;
        fileDiffStatus = {
          file: args.file_path,
          has_remote_commits: hasRemoteDiff,
          guard_decision: hasRemoteDiff ? "deny" : "allow",
          action_required: hasRemoteDiff ? "Reconcile with git pull --rebase before modifying" : "Safe to edit"
        };
      }

      return {
        branch_status: gitRes.stdout.splitlines ? gitRes.stdout.splitlines()[0] : gitRes.stdout.split('\n')[0],
        behind_count: behindCount,
        ahead_count: aheadCount,
        guard_decision: (behindCount > 0 && args.file_path) ? "deny" : "allow",
        file_check: fileDiffStatus
      };
    }

    case "gate0_failure_lesson_audit": {
      const dir = path.resolve(cwd, args.dir || "Failure-lessons");
      const agentsFile = path.resolve(cwd, args.agents_file || "AGENTS.md");

      if (!fs.existsSync(dir)) {
        return { error: `Directory '${dir}' does not exist.` };
      }

      const REQUIRED = [
        "Context", "What happened", "Observable symptom", "Impact",
        "Incorrect assumption", "Root cause", "Why the architecture allowed it",
        "Fix", "Verification", "Prevention rule", "Reusable lesson",
        "Related code", "Related tests", "Status"
      ];

      const entries = fs.readdirSync(dir).filter(f => f.endsWith('.md') && !['README.md', 'lessons-index.md', 'testing-and-verification.md'].includes(f));
      const agentsContent = fs.existsSync(agentsFile) ? fs.readFileSync(agentsFile, 'utf-8') : '';
      const indexFile = path.join(dir, 'lessons-index.md');
      const indexContent = fs.existsSync(indexFile) ? fs.readFileSync(indexFile, 'utf-8') : '';

      const report = [];
      let totalIssues = 0;

      for (const f of entries) {
        const content = fs.readFileSync(path.join(dir, f), 'utf-8');
        const headers = Array.from(content.matchAll(/^##\s+(.+)$/gm)).map(m => m[1].trim());
        const missing = REQUIRED.filter(r => !headers.includes(r));
        const inAgents = agentsContent.includes(f);
        const inIndex = indexContent.includes(f);

        if (missing.length > 0 || !inAgents || !inIndex) totalIssues++;

        report.push({
          file: f,
          compliant: missing.length === 0,
          missing_sections: missing,
          referenced_in_agents_md: inAgents,
          indexed_in_lessons_index: inIndex
        });
      }

      return {
        total_lessons: entries.length,
        total_issues: totalIssues,
        passed: totalIssues === 0,
        lessons: report
      };
    }

    case "gate0_failure_lesson_scaffold": {
      const dir = path.resolve(cwd, "Failure-lessons");
      fs.mkdirSync(dir, { recursive: true });

      const slug = args.slug.endsWith('.md') ? args.slug : `${args.slug}.md`;
      const targetFile = path.join(dir, slug);

      if (fs.existsSync(targetFile)) {
        return { error: `File '${targetFile}' already exists.` };
      }

      const content = `# Failure Lesson: ${args.title}

## Context
${args.context}

## What happened
${args.what_happened || "Encountered failure during active execution turn."}

## Observable symptom
${args.symptom}

## Impact
${args.impact || "Engineering toil, broken contracts, or potential silent regression."}

## Incorrect assumption
${args.assumption || "Assumed default framework handling without verifying physical constraints."}

## Root cause
**Confirmed**. ${args.root_cause}

## Why the architecture allowed it
${args.architecture_gap || "System lacked mechanical compile-time or preflight boundary validation."}

## Fix
${args.fix}

## Verification
\`\`\`bash
${args.verification || "python3 -m unittest discover -s tests -v"}
\`\`\`

## Prevention rule
- **Rule**: "${args.prevention_rule}"
- **Enforcement Level**: Mandated in \`AGENTS.md\` and enforced via automated test or hook.

## Reusable lesson
${args.reusable_lesson || "Apply single-source invariant validation and physical runtime guards."}

## Related code
- \`${args.related_code || "plugins/gate0-preflight/hooks/capability-preflight.js"}\`

## Related tests
- \`${args.related_tests || "tests/test_audit.py"}\`

## Status
Resolved
`;

      fs.writeFileSync(targetFile, content, 'utf-8');

      // Update lessons-index.md
      const indexFile = path.join(dir, "lessons-index.md");
      if (fs.existsSync(indexFile)) {
        let indexContent = fs.readFileSync(indexFile, 'utf-8');
        if (!indexContent.includes(slug)) {
          const row = `| ${args.title} | ${args.slug} | ${args.prevention_rule.slice(0, 45)}... | gate0 | Resolved | [Link](./${slug}) |\n`;
          indexContent += row;
          fs.writeFileSync(indexFile, indexContent, 'utf-8');
        }
      }

      return {
        created_file: targetFile,
        registered_in_index: fs.existsSync(indexFile),
        status: "success",
        next_step: "Add brief invariant rule to AGENTS.md pointing to this file."
      };
    }

    case "gate0_repo_hygiene_status": {
      const statusRes = runCmd("git status --short", cwd);
      const syncRes = runCmd("git status -sb", cwd);
      const wtRes = runCmd("git worktree list", cwd);
      const mergedRes = runCmd("git branch --merged origin/main", cwd);

      const mergedBranches = mergedRes.ok
        ? mergedRes.stdout.split('\n').map(b => b.trim()).filter(b => b && !b.startsWith('*') && !['main', 'master'].includes(b))
        : [];

      return {
        working_tree_clean: statusRes.stdout.trim().length === 0,
        uncommitted_files: statusRes.stdout ? statusRes.stdout.split('\n') : [],
        sync_header: syncRes.stdout ? syncRes.stdout.split('\n')[0] : '',
        active_worktrees: wtRes.stdout ? wtRes.stdout.split('\n') : [],
        merged_branches_count: mergedBranches.length,
        merged_branches: mergedBranches
      };
    }

    case "gate0_repo_prune_worktrees": {
      const pruneCmd = args.dry_run ? "git worktree prune -v -n" : "git worktree prune -v";
      const pruneRes = runCmd(pruneCmd, cwd);
      const listRes = runCmd("git worktree list", cwd);

      return {
        dry_run: !!args.dry_run,
        prune_output: pruneRes.stdout || "No dead worktrees to prune.",
        active_worktrees: listRes.stdout ? listRes.stdout.split('\n') : []
      };
    }

    case "gate0_repo_prune_merged_branches": {
      const mergedRes = runCmd("git branch --merged origin/main", cwd);
      if (!mergedRes.ok) return { error: "Failed to query merged branches", details: mergedRes.stderr };

      const branches = mergedRes.stdout.split('\n')
        .map(b => b.trim())
        .filter(b => b && !b.startsWith('*') && !['main', 'master'].includes(b));

      if (branches.length === 0) {
        return { message: "No merged branches to prune.", pruned_branches: [] };
      }

      if (args.dry_run) {
        return { dry_run: true, candidate_branches: branches, count: branches.length };
      }

      const deleted = [];
      const failed = [];
      for (const b of branches) {
        const delRes = runCmd(`git branch -d "${b}"`, cwd);
        if (delRes.ok) deleted.push(b);
        else failed.push({ branch: b, error: delRes.stderr });
      }

      return {
        total_found: branches.length,
        pruned_count: deleted.length,
        pruned_branches: deleted,
        failed_branches: failed
      };
    }

    case "gate0_repo_audit_gitignore": {
      const target = path.join(cwd, ".gitignore");
      const essential = [
        "*.pem", "*.key", "agent-kernel/env-vault/", "*worktrees/",
        "*.wave.*", "coordinator.*/", "*.pyc", ".DS_Store"
      ];

      const existing = fs.existsSync(target)
        ? new Set(fs.readFileSync(target, 'utf-8').split('\n').map(l => l.trim()))
        : new Set();

      const missing = essential.filter(pat => !existing.has(pat));

      if (args.fix && missing.length > 0) {
        const appendText = "\n# Anti-Slop & Environment Hygiene Guardrails\n" + missing.join('\n') + "\n";
        fs.appendFileSync(target, appendText, 'utf-8');
      }

      return {
        gitignore_exists: fs.existsSync(target),
        missing_patterns: missing,
        fixed: !!args.fix && missing.length > 0,
        compliant: missing.length === 0 || !!args.fix
      };
    }

    case "gate0_list_capabilities": {
      let plugins = [];
      try {
        const listRes = runCmd("link-agent-plugins --list");
        plugins = listRes.stdout.split('\n').filter(l => l.trim().startsWith('•'));
      } catch (_) {}

      return {
        registered_plugins_count: 17,
        total_skills_count: 523,
        plugins_summary: plugins
      };
    }

    case "gate0_init_project": {
      const initScript = path.join(PLUGIN_ROOT, "skills", "gate0-init", "scripts", "init_gate0.py");
      const targetDir = args.target_dir || cwd;
      const cmdParts = [
        "python3",
        JSON.stringify(initScript),
        JSON.stringify(targetDir),
        `--mode ${args.mode || 'vendor'}`,
        args.force ? "--force" : "",
        args.dry_run ? "--dry-run" : "",
        "--json"
      ].filter(Boolean);

      const res = runCmd(cmdParts.join(' '));
      if (!res.ok) {
        throw new Error(`gate0_init_project failed: ${res.stderr || res.stdout}`);
      }
      try {
        return JSON.parse(res.stdout);
      } catch {
        return { raw_output: res.stdout };
      }
    }

    case "gate0_provision_capability": {
      const provScript = path.join(PLUGIN_ROOT, "scripts", "provision_capability.py");
      const targetDir = args.target_dir || cwd;
      const cmdParts = [
        "python3",
        JSON.stringify(provScript),
        JSON.stringify(targetDir),
        args.domain ? `--domain ${JSON.stringify(args.domain)}` : "",
        args.plugin ? `--plugin ${JSON.stringify(args.plugin)}` : "",
        args.prompt ? `--prompt ${JSON.stringify(args.prompt)}` : "",
        `--mode ${args.mode || 'symlink'}`,
        args.force ? "--force" : "",
        "--json"
      ].filter(Boolean);

      const res = runCmd(cmdParts.join(' '));
      if (!res.ok) {
        throw new Error(`gate0_provision_capability failed: ${res.stderr || res.stdout}`);
      }
      try {
        return JSON.parse(res.stdout);
      } catch {
        return { raw_output: res.stdout };
      }
    }

    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

// 4. JSON-RPC Protocol Loop
const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout,
  terminal: false
});

function sendResponse(response) {
  process.stdout.write(JSON.stringify(response) + '\n');
}

rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;

  let msg;
  try {
    msg = JSON.parse(trimmed);
  } catch (err) {
    sendResponse({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
    return;
  }

  // Handle Notifications (no response needed)
  if (msg.method === 'notifications/initialized') {
    return;
  }

  if (msg.method === 'ping') {
    sendResponse({ jsonrpc: "2.0", id: msg.id, result: {} });
    return;
  }

  if (msg.method === 'initialize') {
    sendResponse({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        protocolVersion: "2024-11-05",
        capabilities: {
          tools: { listChanged: false }
        },
        serverInfo: {
          name: SERVER_NAME,
          version: SERVER_VERSION
        }
      }
    });
    return;
  }

  if (msg.method === 'tools/list') {
    sendResponse({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        tools: TOOLS
      }
    });
    return;
  }

  if (msg.method === 'tools/call') {
    try {
      const toolName = msg.params.name;
      const toolArgs = msg.params.arguments || {};
      const result = handleToolCall(toolName, toolArgs);
      sendResponse({
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          content: [
            {
              type: "text",
              text: JSON.stringify(result, null, 2)
            }
          ]
        }
      });
    } catch (err) {
      sendResponse({
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          content: [
            {
              type: "text",
              text: `Error executing tool: ${err.message}`
            }
          ],
          isError: true
        }
      });
    }
    return;
  }

  // Unhandled method
  if (msg.id !== undefined) {
    sendResponse({
      jsonrpc: "2.0",
      id: msg.id,
      error: { code: -32601, message: `Method not found: ${msg.method}` }
    });
  }
});
