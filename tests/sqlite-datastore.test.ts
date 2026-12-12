import { afterEach, describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { openDatabase, openLockDatabase, openReadOnlyDatabase } from '../src/persistence/sqlite/datastore';
import { ConnectorSettings } from '../src/agent/connector-settings';
import { QualityLoop } from '../src/agent/quality-loop';
import { CustomerContextStore } from '../src/agent/customer-context';
import { RsiLedger } from '../src/domain/rsi-ledger';
import { MemoryStore } from '../src/domain/memory-store';

// #247: one module opens every SQLite connection and gives it the same settings: WAL, a 5 s busy
// timeout, and foreign keys where the store asks for them.
const homes: string[] = [];
afterEach(() => {
  for (const dir of homes.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function home(): string {
  const dir = mkdtempSync(join(tmpdir(), 'wa-datastore-'));
  homes.push(dir);
  return dir;
}
const pragma = (db: Database, name: string) => Object.values(db.query(`PRAGMA ${name}`).get() ?? {})[0];

describe('openDatabase (#247)', () => {
  it('opens a data file in WAL mode with a 5 s busy timeout', () => {
    const db = openDatabase(join(home(), 'store.sqlite'));
    expect(pragma(db, 'journal_mode')).toBe('wal');
    expect(pragma(db, 'busy_timeout')).toBe(5000);
    expect(pragma(db, 'foreign_keys')).toBe(0);
    db.close();
  });

  it('turns foreign keys on when the store asks', () => {
    const db = openDatabase(join(home(), 'store.sqlite'), { foreignKeys: true });
    expect(pragma(db, 'foreign_keys')).toBe(1);
    db.close();
  });

  it('keeps :memory: for tests', () => {
    const db = openDatabase(':memory:');
    expect(pragma(db, 'busy_timeout')).toBe(5000);
    db.close();
  });

  it('refuses to create a file that must already exist', () => {
    const path = join(home(), 'missing.sqlite');
    expect(() => openDatabase(path, { create: false })).toThrow();
    expect(existsSync(path)).toBe(false);
  });

  it('opens a file read-only, which refuses writes and leaves the file as it was', () => {
    const path = join(home(), 'store.sqlite');
    openDatabase(path).close();
    const db = openReadOnlyDatabase(path);
    expect(() => db.run('CREATE TABLE t (x)')).toThrow();
    db.close();
  });

  it('opens a lock file that fails at once when busy and stays out of WAL', () => {
    const db = openLockDatabase(join(home(), 'lease.sqlite'));
    expect(pragma(db, 'busy_timeout')).toBe(0);
    expect(pragma(db, 'journal_mode')).not.toBe('wal');
    db.close();
  });
});

describe('every store opens through the datastore (#247)', () => {
  it('no source file outside the datastore calls new Database(', () => {
    const root = join(import.meta.dir, '..', 'src');
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (path.endsWith('.ts') && /new Database\(/.test(readFileSync(path, 'utf8'))) offenders.push(relative(root, path));
      }
    };
    walk(root);
    expect(offenders.filter((file) => file !== join('persistence', 'sqlite', 'datastore.ts'))).toEqual([]);
  });

  // These four set no busy timeout of their own before #247.
  const STORES: Array<[string, (dbPath: string) => { close(): void }]> = [
    ['agent-connectors.sqlite', (dbPath) => new ConnectorSettings({ dbPath })],
    ['agent-quality.sqlite', (dbPath) => new QualityLoop({ dbPath })],
    ['agent-customer.sqlite', (dbPath) => new CustomerContextStore({ dbPath })],
    ['rsi-ledger.sqlite', (dbPath) => new RsiLedger({ dbPath })],
  ];
  for (const [file, open] of STORES) {
    it(`${file} is in WAL mode`, () => {
      const path = join(home(), file);
      open(path).close();
      const check = new Database(path, { readonly: true });
      expect(pragma(check, 'journal_mode')).toBe('wal');
      check.close();
    });
  }

  it('the main database still gets its own tuning on top', () => {
    const dataDir = home();
    const memory = new MemoryStore({ dataDir });
    memory.close();
    const check = new Database(join(dataDir, 'fable_whatsapp.db'), { readonly: true });
    expect(pragma(check, 'journal_mode')).toBe('wal');
    check.close();
  });
});
