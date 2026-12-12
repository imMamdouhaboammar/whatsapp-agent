import { constants, Database } from 'bun:sqlite';
import { closeSync, existsSync, openSync, readdirSync, readSync } from 'node:fs';
import { join, relative } from 'node:path';
import { readSchemaVersions, type SchemaVersion } from './migrations';

/** #248: one data file and the schema version of each store inside it. */
export interface DataFileStatus {
  /** Path relative to the data directory. */
  file: string;
  /** Empty for a file that records no schema version. */
  stores: SchemaVersion[];
  /** Set when the file could not be read; the other files are still reported. */
  error?: string;
}

const SQLITE_HEADER = 'SQLite format 3\0';
const DATA_FILE = /\.(sqlite|sqlite3|db)$/;

function isSqliteFile(path: string): boolean {
  const header = Buffer.alloc(SQLITE_HEADER.length);
  const fd = openSync(path, 'r');
  try {
    return readSync(fd, header, 0, header.length, 0) === header.length && header.toString('latin1') === SQLITE_HEADER;
  } finally {
    closeSync(fd);
  }
}

/** Data files under the directory, sorted; WAL and shared-memory side files are not databases. */
function dataFiles(dataDir: string): string[] {
  if (!existsSync(dataDir)) return [];
  const entries = readdirSync(dataDir, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && DATA_FILE.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((path) => {
      try {
        return isSqliteFile(path);
      } catch {
        return true; // Unreadable: listed with its error below rather than hidden.
      }
    })
    .toSorted();
}

/**
 * The Team Coordinator, its host and four of its modules keep their own version tables from before
 * the shared runner.
 */
const OWN_VERSION_TABLES = [
  { table: 'tc_schema_migrations', store: 'team_coordinator' },
  { table: 'tc_host_migrations', store: 'team_coordinator.host' },
  { table: 'tc_activation_schema', store: 'team_coordinator.activation' },
  { table: 'tc_approval_schema', store: 'team_coordinator.approval' },
  { table: 'tc_dependency_schema', store: 'team_coordinator.dependency' },
  { table: 'tc_policy_schema', store: 'team_coordinator.policy' },
] as const;

/** Binary order, the same as `ORDER BY store` in SQLite and on every machine. */
function byStoreName(left: SchemaVersion, right: SchemaVersion): number {
  if (left.store === right.store) return 0;
  return left.store < right.store ? -1 : 1;
}

function teamCoordinatorVersions(db: Database): SchemaVersion[] {
  return OWN_VERSION_TABLES.flatMap(({ table, store }) => {
    const tracked = db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
    if (!tracked) return [];
    const row = db.query<{ version: number | null }, []>(`SELECT MAX(version) AS version FROM ${table}`).get();
    return row?.version ? [{ store, version: row.version }] : [];
  });
}

/**
 * A file with no write-ahead log and no rollback journal is complete on disk, so it is opened
 * immutable, which creates no -wal or -shm side files. With a log or a journal present (the app is
 * running, or stopped mid-write) a plain read-only open sees the newest rows or rolls the journal
 * back; SQLite may then add a missing -shm file.
 */
function openForStatus(path: string): Database {
  if (existsSync(`${path}-wal`) || existsSync(`${path}-journal`)) return new Database(path, { readonly: true });
  return new Database(`file:${path.split('/').map(encodeURIComponent).join('/')}?immutable=1`, constants.SQLITE_OPEN_READONLY | constants.SQLITE_OPEN_URI);
}

/** Reads every data file read-only; nothing is created or migrated. */
export function collectSchemaStatus(dataDir: string): DataFileStatus[] {
  let files: string[];
  try {
    files = dataFiles(dataDir);
  } catch (error) {
    return [{ file: '.', stores: [], error: error instanceof Error ? error.message : String(error) }];
  }
  return files.map((path) => {
    const file = relative(dataDir, path);
    try {
      const db = openForStatus(path);
      try {
        const stores = [...readSchemaVersions(db), ...teamCoordinatorVersions(db)];
        return { file, stores: stores.toSorted(byStoreName) };
      } finally {
        db.close();
      }
    } catch (error) {
      return { file, stores: [], error: error instanceof Error ? error.message : String(error) };
    }
  });
}

export function formatSchemaStatus(dataDir: string, status: readonly DataFileStatus[]): string {
  if (status.length === 0) return `No data files in ${dataDir} yet.`;
  const lines = [`Schema versions in ${dataDir}:`, ''];
  for (const { file, stores, error } of status) {
    if (error) {
      lines.push(`${file}: could not be read (${error})`);
      continue;
    }
    if (stores.length === 0) {
      lines.push(`${file}: no schema version recorded`);
      continue;
    }
    lines.push(`${file}:`);
    for (const { store, version } of stores) lines.push(`  ${store}  v${version}`);
  }
  return lines.join('\n');
}
