import { describe, expect, it } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// WA-AUDIT-15 (#256): one Bun version for CI and the shipped image, taken from .bun-version.
const root = join(import.meta.dir, '..');
const pinned = readFileSync(join(root, '.bun-version'), 'utf8').trim();
const workflowsDir = join(root, '.github', 'workflows');
const workflows = readdirSync(workflowsDir).filter((name) => /\.ya?ml$/.test(name));

describe('Bun version pin (WA-AUDIT-15, #256)', () => {
  it('pins an exact Bun release', () => {
    expect(pinned).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it('makes every setup-bun step read .bun-version', () => {
    for (const name of workflows) {
      const source = readFileSync(join(workflowsDir, name), 'utf8');
      const setups = source.match(/oven-sh\/setup-bun@/g)?.length ?? 0;
      const fromFile = source.match(/bun-version-file:\s*\.bun-version\b/g)?.length ?? 0;
      expect({ name, fromFile }).toEqual({ name, fromFile: setups });
      expect(source).not.toMatch(/bun-version:\s/);
    }
  });

  it('builds the Docker image on the same Bun release', () => {
    const images = [...readFileSync(join(root, 'Dockerfile'), 'utf8').matchAll(/^FROM oven\/bun:([^\s]+)/gm)].map((match) => match[1]);
    expect(images).toEqual([pinned, `${pinned}-slim`]);
  });
});
