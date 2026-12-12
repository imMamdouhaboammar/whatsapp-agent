import { Database } from 'bun:sqlite';
import { closeSync, openSync, readdirSync, readSync } from 'node:fs';
import { join, relative } from 'node:path';
import { readSchemaVersions, type SchemaVersion } from './migrations';

/** #248: one data file and the schema version of each store inside it. */
export interface DataFileStatus {
  /** Path relative to the data directory. */
  file: string;
  /** Empty for a file that records no schema version. */
  stores: SchemaVersion[];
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
  const entries = readdirSync(dataDir, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && DATA_FILE.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name))
    .filter(isSqliteFile)
    .toSorted();
}

/** The Team Coordinator keeps its own version table from before the shared runner. */
function teamCoordinatorVersion(db: Database): SchemaVersion[] {
  const tracked = db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'tc_schema_migrations'").get();
  if (!tracked) return [];
  const row = db.query<{ version: number | null }, []>('SELECT MAX(version) AS version FROM tc_schema_migrations').get();
  return row?.version ? [{ store: 'team_coordinator', version: row.version }] : [];
}

/** Reads every data file read-only; nothing is created or migrated. */
export function collectSchemaStatus(dataDir: string): DataFileStatus[] {
  return dataFiles(dataDir).map((path) => {
    const db = new Database(path, { readonly: true });
    try {
      return { file: relative(dataDir, path), stores: [...readSchemaVersions(db), ...teamCoordinatorVersion(db)] };
    } finally {
      db.close();
    }
  });
}

export function formatSchemaStatus(dataDir: string, status: readonly DataFileStatus[]): string {
  if (status.length === 0) return `No data files in ${dataDir} yet.`;
  const lines = [`Schema versions in ${dataDir}:`, ''];
  for (const { file, stores } of status) {
    if (stores.length === 0) {
      lines.push(`${file}: no schema version recorded`);
      continue;
    }
    lines.push(`${file}:`);
    for (const { store, version } of stores) lines.push(`  ${store}  v${version}`);
  }
  return lines.join('\n');
}
