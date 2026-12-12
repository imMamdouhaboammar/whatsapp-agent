import { afterAll } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// WA-AUDIT-14 (#255): `resolveDataDir()` falls back to ./data, the same folder the
// server uses for WhatsApp credentials and SQLite state. Point DATA_DIR at a fresh
// temp folder for the whole test run so no default path can reach the real one.
const isolatedDataDir = mkdtempSync(join(tmpdir(), 'wa-test-data-'));
process.env.DATA_DIR = isolatedDataDir;
process.env.WA_TEST_DATA_ROOT = isolatedDataDir;

// A hook registered in a preload file runs once, after every test file has finished.
afterAll(() => {
  rmSync(isolatedDataDir, { recursive: true, force: true });
});
