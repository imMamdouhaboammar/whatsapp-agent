import type { Database } from 'bun:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { basename, join } from 'node:path';
import { SessionOwnership } from '../../transport/session-ownership';
import { openDatabase, openReadOnlyDatabase } from '../sqlite/datastore';
import { DATA_DIRECTORIES, DATA_FILE_IDS, existingDataFilePath } from '../sqlite/data-files';
import { runMigrations } from '../sqlite/migrations';
import { type ContactColumn, inventoryEntry, type ParentLink, type TableEntry } from './inventory';

/**
 * #249 part 2: export and erase one contact across every data file, as the inventory describes.
 * A contact is named by a phone number; its keys are that number, its chat JIDs, every alias the
 * contact directory links to it (a LID, say) and its directory contact ids.
 */

const MIN_DIGITS = 7;
const MAX_DIGITS = 15;
const ERASED_TEXT = '{"erased":true}';
const AUDIT_STORE = 'privacy.erasures';
const MAIN_FILE = 'main' as const;

export interface ContactKeys {
  /** The number as digits only, with no + or leading 00. */
  readonly digits: string;
  /** Every value a store may use to point at the contact. */
  readonly keys: readonly string[];
}

export type ExportedRow = Record<string, unknown>;

export interface ContactExport {
  readonly format: 'fable-whatsapp-contact-export';
  readonly formatVersion: 1;
  readonly exportedAt: number;
  readonly contact: { readonly phone: string; readonly keys: readonly string[] };
  /** Rows by data file, then by table. */
  readonly tables: Record<string, Record<string, ExportedRow[]>>;
  /** `file/table` for tables this build does not know, so a reader can check them by hand. */
  readonly unclassified: string[];
}

export interface ErasureResult {
  /** SHA-256 of the number's digits, as written to the audit row. */
  readonly contactHash: string;
  /** Rows deleted, by `file/table`. */
  readonly removed: Record<string, number>;
  /** Send ledger rows kept with their text and number taken out. */
  readonly wiped: Record<string, number>;
  /** Opt-out rows kept on purpose. */
  readonly kept: Record<string, number>;
  readonly unclassified: string[];
}

/** Digits of a phone number typed with spaces, dashes, brackets, a + or a leading 00. */
function phoneDigits(input: string): string {
  const compact = input.trim().replaceAll(/[\s().-]/g, '');
  const digits = compact.startsWith('+') ? compact.slice(1) : compact.startsWith('00') ? compact.slice(2) : compact;
  if (!/^\d+$/.test(digits) || digits.length < MIN_DIGITS || digits.length > MAX_DIGITS) {
    throw new Error(`"${input}" is not a phone number; give it with its country code, like +201001234567`);
  }
  return digits;
}

function placeholders(values: readonly unknown[]): string {
  return values.map(() => '?').join(',');
}

function tableNames(db: Database): string[] {
  return db
    .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all()
    .map((row) => row.name);
}

function columnNames(db: Database, table: string): Set<string> {
  return new Set(db.query<{ name: string }, []>(`PRAGMA table_info("${table}")`).all().map((row) => row.name));
}

/** Directory aliases and contact ids linked to any of the number's own JIDs. */
function directoryKeys(dataDir: string, jids: readonly string[]): string[] {
  const path = existingDataFilePath('contactIdentity', dataDir);
  if (!existsSync(path)) return [];
  const db = openReadOnlyDatabase(path);
  try {
    if (!tableNames(db).includes('identity_aliases')) return [];
    const contactIds = db
      .query<{ contact_id: string }, string[]>(`SELECT DISTINCT contact_id FROM identity_aliases WHERE jid IN (${placeholders(jids)})`)
      .all(...jids)
      .map((row) => row.contact_id);
    if (contactIds.length === 0) return [];
    const aliases = db
      .query<{ jid: string }, string[]>(`SELECT DISTINCT jid FROM identity_aliases WHERE contact_id IN (${placeholders(contactIds)})`)
      .all(...contactIds)
      .map((row) => row.jid);
    return [...contactIds, ...aliases];
  } finally {
    db.close();
  }
}

export function resolveContactKeys(dataDir: string, phone: string): ContactKeys {
  const digits = phoneDigits(phone);
  const jids = [`${digits}@s.whatsapp.net`, `${digits}@c.us`];
  const keys = new Set([digits, `+${digits}`, ...jids, ...directoryKeys(dataDir, jids)]);
  return { digits, keys: [...keys] };
}

/** A SQL condition and its values for the rows of one table that point at the contact. */
interface Match {
  readonly sql: string;
  readonly values: string[];
}

/** The phone column with formatting stripped, so "+20 (100) 000-0001" compares as digits. */
function digitsOf(column: string): string {
  return ['+', ' ', '-', '(', ')', '.'].reduce((expression, symbol) => `replace(${expression}, '${symbol}', '')`, `"${column}"`);
}

function columnMatch(columns: readonly ContactColumn[], present: Set<string>, contact: ContactKeys): Match[] {
  return columns
    .filter((column) => present.has(column.name))
    .map((column) =>
      column.phone
        ? { sql: `${digitsOf(column.name)} = ?`, values: [contact.digits] }
        : { sql: `"${column.name}" IN (${placeholders(contact.keys)})`, values: [...contact.keys] }
    );
}

function parentMatch(db: Database, link: ParentLink, present: Set<string>, tables: Set<string>, contact: ContactKeys): Match[] {
  const parent = inventoryEntry(link.parent);
  if (!tables.has(link.parent) || parent?.kind !== 'contact' || !parent.columns) return [];
  const own = columnMatch(parent.columns, columnNames(db, link.parent), contact);
  if (own.length === 0) return [];
  const where = own.map((match) => match.sql).join(' OR ');
  const values = own.flatMap((match) => match.values);
  return link.columns
    .filter((column) => present.has(column))
    .map((column) => ({ sql: `"${column}" IN (SELECT "${link.parentKey}" FROM "${link.parent}" WHERE ${where})`, values }));
}

function tableMatch(db: Database, table: string, entry: TableEntry, tables: Set<string>, contact: ContactKeys): Match | undefined {
  if (entry.kind === 'team' || entry.kind === 'none') return undefined;
  const present = columnNames(db, table);
  const parts = [
    ...columnMatch(entry.columns ?? [], present, contact),
    ...(entry.kind === 'contact' ? (entry.via ?? []).flatMap((link) => parentMatch(db, link, present, tables, contact)) : []),
  ];
  if (parts.length === 0) return undefined;
  return { sql: parts.map((part) => `(${part.sql})`).join(' OR '), values: parts.flatMap((part) => part.values) };
}

interface DataFileHandle {
  readonly name: string;
  readonly path: string;
}

function existingDataFiles(dataDir: string): DataFileHandle[] {
  return DATA_FILE_IDS.map((id) => existingDataFilePath(id, dataDir))
    .filter((path) => existsSync(path))
    .map((path) => ({ name: basename(path), path }));
}

export function exportContact(options: { dataDir: string; phone: string; now?: number }): ContactExport {
  const contact = resolveContactKeys(options.dataDir, options.phone);
  const tables: Record<string, Record<string, ExportedRow[]>> = {};
  const unclassified: string[] = [];
  for (const file of existingDataFiles(options.dataDir)) {
    const db = openReadOnlyDatabase(file.path);
    try {
      const names = tableNames(db);
      const present = new Set(names);
      for (const table of names) {
        const entry = inventoryEntry(table);
        if (!entry) {
          unclassified.push(`${file.name}/${table}`);
          continue;
        }
        const match = tableMatch(db, table, entry, present, contact);
        if (!match) continue;
        const rows = db.query<ExportedRow, string[]>(`SELECT * FROM "${table}" WHERE ${match.sql}`).all(...match.values);
        if (rows.length === 0) continue;
        const byTable = tables[file.name] ?? {};
        byTable[table] = rows;
        tables[file.name] = byTable;
      }
    } finally {
      db.close();
    }
  }
  return {
    format: 'fable-whatsapp-contact-export',
    formatVersion: 1,
    exportedAt: options.now ?? Date.now(),
    contact: { phone: `+${contact.digits}`, keys: contact.keys },
    tables,
    unclassified,
  };
}

function hasParentLink(table: string): boolean {
  const entry = inventoryEntry(table);
  return entry?.kind === 'contact' && entry.via !== undefined;
}

/** Rows that point at another table's rows go first, while their parents can still be found. */
function byParentsLast(a: string, b: string): number {
  return Number(hasParentLink(b)) - Number(hasParentLink(a)) || a.localeCompare(b);
}

function recordErasure(dataDir: string, contactHash: string, now: number, rows: Record<string, number>): void {
  const db = openDatabase(existingDataFilePath(MAIN_FILE, dataDir));
  try {
    runMigrations(db, AUDIT_STORE, [
      {
        version: 1,
        name: 'erasure audit',
        up: (migrating) =>
          migrating.run(
            'CREATE TABLE IF NOT EXISTS data_subject_erasures (id TEXT PRIMARY KEY, contact_hash TEXT NOT NULL, erased_at INTEGER NOT NULL, rows_json TEXT NOT NULL)'
          ),
      },
    ]);
    db.query('INSERT INTO data_subject_erasures (id, contact_hash, erased_at, rows_json) VALUES (?, ?, ?, ?)').run(randomUUID(), contactHash, now, JSON.stringify(rows));
  } finally {
    db.close();
  }
}

/**
 * Deletes every row about the contact, keeps send ledger rows with the text and number taken out,
 * keeps opt-outs, and writes an audit row with the number's hash. It holds the session lease, so it
 * refuses while an agent is running; stop the agent first.
 */
export function eraseContact(options: { dataDir: string; phone: string; now?: number }): ErasureResult {
  const { dataDir } = options;
  const contact = resolveContactKeys(dataDir, options.phone);
  const contactHash = createHash('sha256').update(contact.digits).digest('hex');
  const marker = `erased:${contactHash.slice(0, 16)}`;
  const removed: Record<string, number> = {};
  const wiped: Record<string, number> = {};
  const kept: Record<string, number> = {};
  const unclassified: string[] = [];
  const ownership = SessionOwnership.acquire(join(dataDir, DATA_DIRECTORIES.session.dir));
  try {
    for (const file of existingDataFiles(dataDir)) {
      const db = openDatabase(file.path);
      try {
        const names = tableNames(db);
        const present = new Set(names);
        db.transaction(() => {
          for (const table of names.toSorted(byParentsLast)) {
            const entry = inventoryEntry(table);
            const label = `${file.name}/${table}`;
            if (!entry) {
              unclassified.push(label);
              continue;
            }
            const match = tableMatch(db, table, entry, present, contact);
            if (!match) continue;
            if (entry.kind === 'contact') {
              removed[label] = db.query(`DELETE FROM "${table}" WHERE ${match.sql}`).run(...match.values).changes;
            } else if (entry.kind === 'ledger') {
              const sets = [`"${entry.keyColumn}" = ?`, ...entry.textColumns.map((column) => `"${column}" = ?`)].join(', ');
              const values = [marker, ...entry.textColumns.map(() => ERASED_TEXT), ...match.values];
              wiped[label] = db.query(`UPDATE "${table}" SET ${sets} WHERE ${match.sql}`).run(...values).changes;
            } else if (entry.kind === 'suppression') {
              kept[label] = db.query<{ n: number }, string[]>(`SELECT COUNT(*) AS n FROM "${table}" WHERE ${match.sql}`).get(...match.values)?.n ?? 0;
            }
          }
        }).immediate();
      } finally {
        db.close();
      }
    }
    const now = options.now ?? Date.now();
    recordErasure(dataDir, contactHash, now, { ...removed, ...wiped });
  } finally {
    ownership.release();
  }
  return { contactHash, removed, wiped, kept, unclassified };
}
