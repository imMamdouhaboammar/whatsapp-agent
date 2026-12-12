import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// WA-AUDIT-28 (#269): the stock image must carry the binaries its features shell out to,
// and DEPLOYMENT.md must say which optional tools are and are not included.
const root = join(import.meta.dir, '..');
const dockerfile = readFileSync(join(root, 'Dockerfile'), 'utf8');
const deployment = readFileSync(join(root, 'DEPLOYMENT.md'), 'utf8');

function runnerStage(source: string): string {
  const start = source.search(/^FROM\s+\S+\s+AS\s+runner\b/im);
  expect(start).toBeGreaterThanOrEqual(0);
  return source.slice(start);
}

describe('Docker runtime tools (WA-AUDIT-28, #269)', () => {
  it('installs the webp package (cwebp) in the runner stage while still root', () => {
    const runner = runnerStage(dockerfile);
    const install = runner.search(/apt-get install[^\n]*(?:\\\n[^\n]*)*\bwebp\b/);
    const dropRoot = runner.search(/^USER\s+bun\b/m);
    expect(install).toBeGreaterThanOrEqual(0);
    expect(dropRoot).toBeGreaterThan(install);
  });

  it('cleans the apt lists in the same layer', () => {
    const runner = runnerStage(dockerfile);
    expect(runner).toMatch(/apt-get install[\s\S]*?rm -rf \/var\/lib\/apt\/lists\/\*/);
  });

  it('documents optional system dependencies per feature', () => {
    expect(deployment).toContain('## Optional system dependencies');
    for (const binary of ['cwebp', 'ffmpeg', 'gcloud']) {
      expect(deployment).toMatch(new RegExp(`\\| \`${binary}\``));
    }
  });
});
