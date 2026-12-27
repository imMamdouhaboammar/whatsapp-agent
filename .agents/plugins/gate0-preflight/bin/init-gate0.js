#!/usr/bin/env bun
/**
 * CLI wrapper for Gate 0 Project Initializer
 */

const { spawn } = require('child_process');
const path = require('path');

const scriptPath = path.join(__dirname, '..', 'skills', 'gate0-init', 'scripts', 'init_gate0.py');
const args = [scriptPath, ...process.argv.slice(2)];

const proc = spawn('python3', args, { stdio: 'inherit' });
proc.on('exit', (code) => {
  process.exit(code || 0);
});
