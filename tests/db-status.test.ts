import { afterEach, describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { collectSchemaStatus, formatSchemaStatus } from '../src/persistence/sqlite/db-status';
import { ConnectorSettings } from '../src/agent/connector-settings';
import { CeoExecutiveSettingsStore } from '../src/agent/team-coordinator/executive/ceo-settings';

// #248: `bun run cli db status` prints each data file's schema versions for support.
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function dataDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'db-status-'));
  dirs.push(dir);
  return dir;
}

describe('db status (#248)', () => {
  it('lists every data file with the schema version of each store in it', () => {
    const dir = dataDir();
    new ConnectorSettings({ dbPath: join(dir, 'agent-connectors.sqlite') }).close();
    new CeoExecutiveSettingsStore(dir).close();
    const legacy = new Database(join(dir, 'old-store.sqlite'));
    legacy.run('CREATE TABLE notes (id TEXT)');
    legacy.close();
    mkdirSync(join(dir, 'auth'));
    writeFileSync(join(dir, 'auth', 'creds.json'), '{}');
    writeFileSync(join(dir, 'notes.txt'), 'not a database');

    const status = collectSchemaStatus(dir);
    expect(status).toEqual([
      { file: 'agent-connectors.sqlite', stores: [{ store: 'agent.connectors', version: 1 }] },
      { file: 'executive-ceo.sqlite', stores: [{ store: 'executive', version: 1 }] },
      { file: 'old-store.sqlite', stores: [] },
    ]);
    const text = formatSchemaStatus(dir, status);
    expect(text).toContain('agent.connectors');
    expect(text).toContain('executive');
    expect(text).toMatch(/old-store\.sqlite[^\n]*no schema version recorded/);
  });

  it('reads the files without changing them', () => {
    const dir = dataDir();
    const legacy = new Database(join(dir, 'old-store.sqlite'));
    legacy.run('CREATE TABLE notes (id TEXT)');
    legacy.close();
    collectSchemaStatus(dir);
    const check = new Database(join(dir, 'old-store.sqlite'), { readonly: true });
    expect(check.query("SELECT name FROM sqlite_master WHERE name = 'schema_migrations'").get()).toBeNull();
    check.close();
  });

  it('reports the Team Coordinator version, which keeps its own table', () => {
    const dir = dataDir();
    const db = new Database(join(dir, 'team-coordinator.sqlite'));
    db.run('CREATE TABLE tc_schema_migrations (version INTEGER PRIMARY KEY NOT NULL) STRICT');
    db.run('INSERT INTO tc_schema_migrations (version) VALUES (1)');
    db.close();
    expect(collectSchemaStatus(dir)).toEqual([
      { file: 'team-coordinator.sqlite', stores: [{ store: 'team_coordinator', version: 1 }] },
    ]);
  });

  it('says so when the data directory has no data files yet', () => {
    const dir = dataDir();
    expect(collectSchemaStatus(dir)).toEqual([]);
    expect(formatSchemaStatus(dir, [])).toContain('No data files');
  });
});
