import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { collectStatusFacts } from '../scripts/status-facts';

// WA-AUDIT-25 (#266): the implementation status page must agree with the code on the
// facts a script can check, so it cannot silently drift again.
const statusPage = readFileSync(join(import.meta.dir, '..', 'docs', 'IMPLEMENTATION_STATUS.md'), 'utf8');
const facts = collectStatusFacts();

describe('implementation status facts (WA-AUDIT-25, #266)', () => {
  it('states the MCP tool counts from the contract inventory', () => {
    expect(statusPage).toContain(`binds **${facts.mcpTools.standaloneManaged}** tools`);
    expect(statusPage).toContain(`${facts.mcpTools.fullProfile} in the full runtime profiles`);
    expect(statusPage).toContain(`${facts.mcpTools.readOnlyNoChannel} read-only tools when no channel is attached`);
  });

  it('describes the HTTP MCP endpoint the way the API server wires it', () => {
    expect(facts.httpMcpEndpointRegistered).toBe(true);
    expect(statusPage).not.toMatch(/no HTTP MCP endpoint/i);
    expect(statusPage).toContain('| HTTP MCP endpoint |');
  });

  it('inventories the Executive Assistant', () => {
    expect(statusPage).toContain('## Executive Assistant (CEO mode)');
  });

  it('records the baseline commit and the command that reproduces the counts', () => {
    expect(statusPage).toMatch(/^# Implementation status at main [0-9a-f]{7,40} \(refreshed \d{4}-\d{2}-\d{2}\)$/m);
    expect(statusPage).toContain('bun scripts/status-facts.ts');
  });
});
