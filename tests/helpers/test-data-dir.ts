import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Creates a fresh, empty data folder for one test. It lives under the run's
 * isolated root (set by tests/setup/isolate-data-dir.ts and removed when the run
 * exits), or under the OS temp folder when the preload did not run.
 */
export function testDataDir(name: string): string {
  const root = process.env.WA_TEST_DATA_ROOT ?? tmpdir();
  const safeName = name.replace(/[^\w-]/g, '-');
  return mkdtempSync(join(root, `${safeName}-`));
}
