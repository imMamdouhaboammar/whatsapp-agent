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
  return withSettings(new Database(path, { create: options.create ?? true }),
    `PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`, 'PRAGMA journal_mode = WAL', ...(options.foreignKeys ? ['PRAGMA foreign_keys = ON'] : []));
}

export interface OpenReadOnlyDatabaseOptions {
  safeIntegers?: boolean;
}

/** A file to read and never write, such as an import source. */
export function openReadOnlyDatabase(path: string, options: OpenReadOnlyDatabaseOptions = {}): Database {
  return withSettings(
    new Database(path, { readonly: true, safeIntegers: options.safeIntegers ?? false }),
    `PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`
  );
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
  return withSettings(new Database(path), 'PRAGMA busy_timeout = 0');
}

/** Applies the settings, closing the connection if any of them fails. */
function withSettings(db: Database, ...statements: string[]): Database {
  try {
    for (const statement of statements) db.run(statement);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
