#!/usr/bin/env bun
/**
 * Remote Diff & GitHub-First Guard Hook for Antigravity (PreToolUse)
 *
 * Prevents agents from blindly modifying files that have newer commits on GitHub.
 * Protects user work done in other workspaces or machines from being overwritten.
 * Contract: GitHub >> Local >> GitHub
 */

import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import crypto from 'node:crypto';

function readStdin() {
  try {
    return fs.readFileSync(0, 'utf-8');
  } catch {
    return '{}';
  }
}

function getRepoRoot(filePath) {
  try {
    const dir = fs.statSync(filePath).isDirectory() ? filePath : path.dirname(filePath);
    return execSync('git rev-parse --show-toplevel', { cwd: dir, encoding: 'utf-8', stdio: ['pipe', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
}

function getUpstreamBranch(repoRoot) {
  try {
    return execSync('git rev-parse --abbrev-ref @{u}', { cwd: repoRoot, encoding: 'utf-8', stdio: ['pipe', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
}

function shouldFetch(repoRoot) {
  try {
    const hash = crypto.createHash('md5').update(repoRoot).digest('hex').slice(0, 12);
    const stampFile = path.join('/tmp', `antigravity_fetch_${hash}`);
    if (fs.existsSync(stampFile)) {
      const mtime = fs.statSync(stampFile).mtimeMs;
      if (Date.now() - mtime < 60000) { // 60 seconds throttle
        return false;
      }
    }
    fs.writeFileSync(stampFile, Date.now().toString());
    return true;
  } catch {
    return false;
  }
}

function fetchRemote(repoRoot) {
  try {
    execSync('git fetch --quiet', { cwd: repoRoot, timeout: 4000, stdio: ['ignore', 'ignore', 'ignore'] });
  } catch {
    // Network timeout or offline - fail open
  }
}

function hasRemoteChanges(repoRoot, filePath, upstream) {
  try {
    const relPath = path.relative(repoRoot, filePath);
    const diff = execSync(`git diff --name-only HEAD...${upstream} -- "${relPath}"`, {
      cwd: repoRoot,
      encoding: 'utf-8',
      timeout: 3000,
      stdio: ['pipe', 'pipe', 'ignore']
    }).trim();
    return diff.length > 0;
  } catch {
    return false;
  }
}

function main() {
  const raw = readStdin();
  let payload = {};
  try {
    payload = JSON.parse(raw);
  } catch {
    process.stdout.write(JSON.stringify({ decision: "allow" }));
    return;
  }

  const toolCall = payload.toolCall || {};
  const args = toolCall.args || {};
  const targetFile = args.Path || args.path || args.filePath || "";

  if (!targetFile || typeof targetFile !== 'string') {
    process.stdout.write(JSON.stringify({ decision: "allow" }));
    return;
  }

  const resolvedPath = path.resolve(targetFile);
  if (!fs.existsSync(resolvedPath)) {
    // New file creation - check if repo root has it on remote
    const repoRoot = getRepoRoot(path.dirname(resolvedPath));
    if (!repoRoot) {
      process.stdout.write(JSON.stringify({ decision: "allow" }));
      return;
    }
    const upstream = getUpstreamBranch(repoRoot);
    if (!upstream) {
      process.stdout.write(JSON.stringify({ decision: "allow" }));
      return;
    }
    if (shouldFetch(repoRoot)) {
      fetchRemote(repoRoot);
    }
    if (hasRemoteChanges(repoRoot, resolvedPath, upstream)) {
      const rel = path.relative(repoRoot, resolvedPath);
      process.stdout.write(JSON.stringify({
        decision: "deny",
        reason: `🚫 [GITHUB-FIRST DIFF GUARD] BLOCKED: File '${rel}' exists with NEWER commits on GitHub ('${upstream}')! Run 'git pull --rebase' to sync remote changes before editing.`
      }));
      return;
    }
    process.stdout.write(JSON.stringify({ decision: "allow" }));
    return;
  }

  const repoRoot = getRepoRoot(resolvedPath);
  if (!repoRoot) {
    process.stdout.write(JSON.stringify({ decision: "allow" }));
    return;
  }

  const upstream = getUpstreamBranch(repoRoot);
  if (!upstream) {
    process.stdout.write(JSON.stringify({ decision: "allow" }));
    return;
  }

  if (shouldFetch(repoRoot)) {
    fetchRemote(repoRoot);
  }

  if (hasRemoteChanges(repoRoot, resolvedPath, upstream)) {
    const rel = path.relative(repoRoot, resolvedPath);
    const reasonMsg = [
      `🚫 [GITHUB-FIRST DIFF GUARD] BLOCKED edit on '${rel}'!`,
      `Remote GitHub branch '${upstream}' contains newer changes for this file that are NOT in your local branch.`,
      `Editing this file blindly will overwrite work done in another workspace or machine.`,
      `MANDATORY ACTION: Run 'git fetch && git diff HEAD...${upstream} -- "${rel}"' to inspect, and 'git pull --rebase' to reconcile before modifying this file.`
    ].join('\n');

    process.stdout.write(JSON.stringify({
      decision: "deny",
      reason: reasonMsg
    }));
    return;
  }

  process.stdout.write(JSON.stringify({ decision: "allow" }));
}

main();
