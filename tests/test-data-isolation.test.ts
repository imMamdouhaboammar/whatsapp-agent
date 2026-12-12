import { describe, expect, it } from 'bun:test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { resolveDataDir } from '../src/domain/data-dir';
import { testDataDir } from './helpers/test-data-dir';

// WA-AUDIT-14 (#255): the suite must never read or write the developer's ./data folder.
const root = join(import.meta.dir, '..');

function testSources(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) return testSources(path);
    return /\.(?:ts|tsx|mjs|js)$/.test(entry) ? [path] : [];
  });
}

describe('test data isolation (WA-AUDIT-14, #255)', () => {
  it('points DATA_DIR at a temp folder for the whole run', () => {
    const active = resolve(resolveDataDir());
    expect(active.startsWith(resolve(tmpdir()))).toBe(true);
    expect(active).not.toBe(resolve(root, 'data'));
  });

  it('creates per-test folders inside the isolated root', () => {
    const dir = testDataDir('isolation-probe');
    expect(relative(resolve(resolveDataDir()), dir).startsWith('..')).toBe(false);
    expect(readdirSync(dir)).toEqual([]);
  });

  it('leaves no hard-coded ./data/ paths in the tests', () => {
    const offenders = testSources(join(root, 'tests'))
      .filter((path) => !path.endsWith('test-data-isolation.test.ts'))
      .filter((path) => /['"`]\.\/data\//.test(readFileSync(path, 'utf8')))
      .map((path) => relative(root, path));
    expect(offenders).toEqual([]);
  });
});
