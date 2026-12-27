#!/usr/bin/env bun
/**
 * Autonomous Capability & Tool Router Hook for Antigravity
 *
 * Runs automatically on PreInvocation and SessionStart:
 * 1. Analyzes the user's prompt (Arabic & English) to determine task intent.
 * 2. Autonomously selects the best matching MCP tools, Skills, and Plugins.
 * 3. Injects exact file paths and tool names into the agent's prompt so it operates
 *    fully autonomously WITHOUT requiring manual user @mentions or prompts.
 */

import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';

function readStdin() {
  try {
    return fs.readFileSync(0, 'utf-8');
  } catch {
    return '{}';
  }
}

function checkGitSyncStatus(cwd) {
  try {
    const status = execSync('git status -sb', { cwd, encoding: 'utf-8', timeout: 1500, stdio: ['pipe', 'pipe', 'ignore'] });
    const behindMatch = status.match(/\[behind\s+(\d+)\]/);
    if (behindMatch) {
      return `⚠️ GITHUB RECONCILIATION NOTICE: Local branch is BEHIND GitHub by ${behindMatch[1]} commit(s). Remote Diff Guard is active. Check 'git diff HEAD..@{u}' before editing.`;
    }
  } catch {}
  return null;
}

const PLUGIN_ROOT = process.env.PLUGIN_ROOT || path.resolve(__dirname, '..');
const SKILLS_BASE = '/Users/mamdouhaboammar/.agents/skills';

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

// Dynamic Capability Routing Rules from catalog.json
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

function matchCapabilities(userInput) {
  const matches = [];
  for (const rule of ROUTING_RULES) {
    if (rule.match.test(userInput)) {
      matches.push(rule);
    }
  }
  return matches;
}

function main() {
  const rawInput = readStdin();
  let payload = {};
  try {
    payload = JSON.parse(rawInput);
  } catch {}

  const userInput = payload.lastUserInput || '';
  const eventName = payload.hookEventName || 'PreInvocation';
  const matches = matchCapabilities(userInput);

  const lines = [
    "==================================================",
    "🤖 AUTONOMOUS CAPABILITY ROUTER: ACTIVE",
    "==================================================",
    "MANDATE: The user expects FULLY AUTONOMOUS specialist tool and skill selection.",
    "Do NOT ask the user if you should use a skill, and do NOT wait for user @mentions.",
    "The system has autonomously analyzed the request and assigned the following capabilities:",
    ""
  ];

  const syncWarning = checkGitSyncStatus(payload.cwd || process.cwd());
  if (syncWarning) {
    lines.push(syncWarning);
    lines.push("");
  }

  const badgeParts = [];

  if (matches.length > 0) {
    lines.push("🎯 AUTO-ASSIGNED SPECIALIST CAPABILITIES FOR THIS TURN:");
    matches.forEach(m => {
      badgeParts.push(m.domain.split(" ")[0]);
      lines.push(`▶ [Domain: ${m.domain}]`);
      lines.push(`  Directive: ${m.directive}`);
      if (m.plugins && m.plugins.length > 0) {
        const cwd = payload.cwd || process.cwd();
        const missing = m.plugins.filter(p => !fs.existsSync(path.join(cwd, '.agents', 'plugins', p)));
        if (missing.length > 0) {
          lines.push(`  ⚡ JIT PROVISIONING REQUIRED: Plugins [${missing.join(', ')}] not yet in local .agents/plugins/!`);
          lines.push(`     Action: Run 'gate0_provision_capability(domain="${m.provision_domain}")' to link them into this project.`);
        }
      }
      if (m.skills.length > 0) {
        lines.push(`  Skills to read:`);
        m.skills.forEach(s => {
          const p = resolveSkillPath(s);
          if (p) {
            lines.push(`    • read_file("${p}")`);
          } else {
            lines.push(`    • Skill: '${s}'`);
          }
        });
      }
      if (m.mcps.length > 0) {
        lines.push(`  MCP Tools to call:`);
        m.mcps.forEach(mcp => lines.push(`    • ${mcp}`));
      }
      if (m.clis.length > 0) {
        lines.push(`  CLI Commands available:`);
        m.clis.forEach(cli => lines.push(`    • ${cli}`));
      }
      lines.push("");
    });

    lines.push("⚡ MANDATORY EXECUTION PROTOCOL:");
    lines.push("1. Call read_file on the matched SKILL.md before generating code or taking action.");
    lines.push("2. Invoke the matched MCP server or CLI rather than writing improvised bash/python scripts.");
    lines.push("3. State your autonomous tool selection briefly on Gate 0, then proceed directly.");
  } else {
    lines.push("General engineering task detected. Consult installed MCPs (gbrain, xerj, rea, e2e) and skills as needed.");
  }

  lines.push("==================================================");
  const contextMessage = lines.join("\n");

  const badgeText = matches.length > 0
    ? `🤖 **Autonomous Tool Router**: Auto-assigned ${matches.length} specialist domain(s) [${badgeParts.slice(0, 3).join(", ")}].`
    : `🤖 **Autonomous Tool Router**: Active.`;

  const output = {
    injectSteps: [
      {
        systemMessage: {
          systemMessage: contextMessage,
          metadata: {
            user_markdown: badgeText
          }
        }
      }
    ],
    hookSpecificOutput: {
      hookEventName: eventName,
      additionalContext: contextMessage
    }
  };

  process.stdout.write(JSON.stringify(output));
}

main();
