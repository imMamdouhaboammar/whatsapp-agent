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

/** The Team Coordinator keeps its own version table from before the shared runner. */
function teamCoordinatorVersion(db: Database): SchemaVersion[] {
  const tracked = db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'tc_schema_migrations'").get();
  if (!tracked) return [];
  const row = db.query<{ version: number | null }, []>('SELECT MAX(version) AS version FROM tc_schema_migrations').get();
  return row?.version ? [{ store: 'team_coordinator', version: row.version }] : [];
}

/**
 * A file with no write-ahead log is complete on disk, so it is opened immutable, which creates no
 * -wal or -shm side files. With a log present (the app is running, or stopped without a checkpoint)
 * the side files already exist and a plain read-only open sees the log's newest rows.
 */
function openForStatus(path: string): Database {
  if (existsSync(`${path}-wal`)) return new Database(path, { readonly: true });
  return new Database(`file:${path.split('/').map(encodeURIComponent).join('/')}?immutable=1`, constants.SQLITE_OPEN_READONLY | constants.SQLITE_OPEN_URI);
}

/** Reads every data file read-only; nothing is created or migrated. */
export function collectSchemaStatus(dataDir: string): DataFileStatus[] {
  return dataFiles(dataDir).map((path) => {
    const file = relative(dataDir, path);
    try {
      const db = openForStatus(path);
      try {
        return { file, stores: [...readSchemaVersions(db), ...teamCoordinatorVersion(db)] };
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
