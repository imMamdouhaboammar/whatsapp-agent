import { constants, Database } from 'bun:sqlite';

/**
 * #247: the one place that opens SQLite connections, so every store gets the same settings. A data
 * file runs in WAL mode (readers never wait for a writer) with a 5 s busy timeout (a writer waits
 * its turn instead of failing at once with SQLITE_BUSY). Foreign keys are on only where the store
 * asks, since older files may hold rows that a newly enforced key would reject.
 */
export const BUSY_TIMEOUT_MS = 5000;

export interface OpenDatabaseOptions {
  /** False for a file that must already exist; the default creates it. */
  create?: boolean;
  foreignKeys?: boolean;
}

export function openDatabase(path: string, options: OpenDatabaseOptions = {}): Database {
  const db = new Database(path, { create: options.create ?? true });
  try {
    db.run(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
    db.run('PRAGMA journal_mode = WAL');
    if (options.foreignKeys) db.run('PRAGMA foreign_keys = ON');
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

/** A file to read and never write, such as an import source. */
export function openReadOnlyDatabase(path: string): Database {
  const db = new Database(path, { readonly: true });
  db.run(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
  return db;
}

/**
 * A complete file read without any side file: SQLite treats it as unchanging and adds no -wal or
 * -shm file. Only for a file with no write-ahead log or rollback journal next to it.
 */
export function openImmutableDatabase(path: string): Database {
  return new Database(`file:${path.split('/').map(encodeURIComponent).join('/')}?immutable=1`,
    constants.SQLITE_OPEN_READONLY | constants.SQLITE_OPEN_URI);
}

/**
 * A file used only as a lock (the WhatsApp session lease). It fails at once when another process
 * holds it, so a second process learns that right away, and it stays out of WAL so an exclusive
 * transaction keeps every other connection out.
 */
export function openLockDatabase(path: string): Database {
  const db = new Database(path);
  db.run('PRAGMA busy_timeout = 0');
  return db;
}
