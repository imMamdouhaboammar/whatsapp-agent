import type { Database } from 'bun:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import { SessionOwnership } from '../../transport/session-ownership';
import { openDatabase, openReadOnlyDatabase } from '../sqlite/datastore';
import { DATA_DIRECTORIES, DATA_FILE_IDS, type DataFileId, existingDataFilePath } from '../sqlite/data-files';
import { runMigrations } from '../sqlite/migrations';
import { type ContactColumn, type ExclusiveNeighbors, inventoryEntry, type ParentLink, type TableEntry } from './inventory';
import { scrubNotebook } from './notebook';

/**
 * #249 part 2: export and erase one contact across every data file, as the inventory describes.
 * A contact is named by a phone number; its keys are that number, its chat JIDs, every alias the
 * contact directory links to it (a LID, say) and its directory contact ids.
 *
 * Erasure plans first: it finds every row in every file before it changes anything, records the
 * erasure as started, then changes the files one by one with the contact directory last, so a run
 * that stops halfway can be run again and still finds the contact's aliases.
 */

const MIN_DIGITS = 7;
const MAX_DIGITS = 15;
const ERASED_TEXT = '{"erased":true}';
const AUDIT_STORE = 'privacy.erasures';
const MAIN_FILE: DataFileId = 'main';
const DIRECTORY_FILE: DataFileId = 'contactIdentity';
/** SQLite's limit on bound values is far above this; chunks keep each statement small. */
const ROWS_PER_STATEMENT = 500;
const SESSION_GUARD = '.wa-session-owner';
const NOTEBOOK_FILE = 'notebook.md';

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
  /** The contact's lines from brand-wide documents, by where they were found. */
  readonly files: Record<string, readonly string[]>;
  /** Names of the contact's WhatsApp session key files; their contents are keys and stay out. */
  readonly sessionFiles: readonly string[];
  /** `file/table` for tables this build does not know, so a reader can check them by hand. */
  readonly unclassified: string[];
}

export interface ErasureResult {
  /** SHA-256 of the number's digits, as written to the audit row. */
  readonly contactHash: string;
  /** Rows deleted, by `file/table`; session key files under `session`. */
  readonly removed: Record<string, number>;
  /** Send ledger rows kept with their text and number taken out, and notebooks edited. */
  readonly wiped: Record<string, number>;
  /** Opt-out rows kept on purpose. */
  readonly kept: Record<string, number>;
  readonly unclassified: string[];
}

/** Digits of a phone number typed with spaces, dashes, brackets, a + or a leading 00. */
function phoneDigits(input: string): string {
  const compact = input.trim().replaceAll(/[\s().-]/g, '');
  const digits = compact.startsWith('+') ? compact.slice(1) : compact.startsWith('00') ? compact.slice(2) : compact;
  if (!/^[1-9]\d+$/.test(digits) || digits.length < MIN_DIGITS || digits.length > MAX_DIGITS) {
    throw new Error(`"${input}" is not a phone number with its country code; give it like +201001234567`);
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
  const path = existingDataFilePath(DIRECTORY_FILE, dataDir);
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

function joinMatches(parts: readonly Match[]): Match | undefined {
  if (parts.length === 0) return undefined;
  return { sql: parts.map((part) => `(${part.sql})`).join(' OR '), values: parts.flatMap((part) => part.values) };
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

/** A table's own rows for the contact, by its contact columns only. */
function ownMatch(db: Database, table: string, tables: Set<string>, contact: ContactKeys): Match | undefined {
  const entry = inventoryEntry(table);
  if (!tables.has(table) || entry?.kind !== 'contact' || !entry.columns) return undefined;
  return joinMatches(columnMatch(entry.columns, columnNames(db, table), contact));
}

function parentMatch(db: Database, link: ParentLink, present: Set<string>, tables: Set<string>, contact: ContactKeys): Match[] {
  const parent = ownMatch(db, link.parent, tables, contact);
  if (!parent) return [];
  return link.columns
    .filter((column) => present.has(column))
    .map((column) => ({ sql: `"${column}" IN (SELECT "${link.parentKey}" FROM "${link.parent}" WHERE ${parent.sql})`, values: parent.values }));
}

/** Rows whose every edge leads to one of the contact's own rows in the same table. */
function neighborMatch(db: Database, table: string, neighbors: ExclusiveNeighbors, tables: Set<string>, contact: ContactKeys): Match[] {
  const own = ownMatch(db, table, tables, contact);
  if (!own || !tables.has(neighbors.edges)) return [];
  const [from, to] = neighbors.ends;
  const core = `SELECT "${neighbors.key}" FROM "${table}" WHERE ${own.sql}`;
  const linked = `SELECT "${to}" FROM "${neighbors.edges}" WHERE "${from}" IN (${core}) UNION SELECT "${from}" FROM "${neighbors.edges}" WHERE "${to}" IN (${core})`;
  const elsewhere = `SELECT "${to}" FROM "${neighbors.edges}" WHERE "${from}" NOT IN (${core}) UNION SELECT "${from}" FROM "${neighbors.edges}" WHERE "${to}" NOT IN (${core})`;
  return [
    {
      sql: `"${neighbors.key}" IN (${linked}) AND "${neighbors.key}" NOT IN (${elsewhere})`,
      values: [...own.values, ...own.values, ...own.values, ...own.values],
    },
  ];
}

function tableMatch(db: Database, table: string, entry: TableEntry, tables: Set<string>, contact: ContactKeys): Match | undefined {
  if (entry.kind === 'team' || entry.kind === 'none' || entry.kind === 'notebook') return undefined;
  const present = columnNames(db, table);
  const parts = [...columnMatch(entry.columns ?? [], present, contact)];
  if (entry.kind === 'contact') {
    parts.push(...(entry.via ?? []).flatMap((link) => parentMatch(db, link, present, tables, contact)));
    if (entry.neighbors) parts.push(...neighborMatch(db, table, entry.neighbors, tables, contact));
  }
  return joinMatches(parts);
}

interface DataFileHandle {
  readonly name: string;
  readonly path: string;
}

/** Every data file that exists, with the contact directory last: its aliases find the contact. */
function existingDataFiles(dataDir: string): DataFileHandle[] {
  const ordered = [...DATA_FILE_IDS.filter((id) => id !== DIRECTORY_FILE), DIRECTORY_FILE];
  return ordered
    .map((id) => existingDataFilePath(id, dataDir))
    .filter((path) => existsSync(path))
    .map((path) => ({ name: basename(path), path }));
}

/** The user part of every JID key, plus the digits: the tokens Baileys puts in session file names. */
function sessionTokens(contact: ContactKeys): Set<string> {
  const tokens = new Set([contact.digits]);
  for (const key of contact.keys) {
    const at = key.indexOf('@');
    if (at > 0) tokens.add(key.slice(0, at));
  }
  return tokens;
}

function sessionFilesOf(dataDir: string, contact: ContactKeys): string[] {
  const dir = join(dataDir, DATA_DIRECTORIES.session.dir);
  if (!existsSync(dir)) return [];
  const tokens = sessionTokens(contact);
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name !== SESSION_GUARD)
    .map((entry) => entry.name)
    .filter((name) => name.split(/[-_.]/).some((part) => tokens.has(part)))
    .toSorted();
}

function notebookPaths(dataDir: string): string[] {
  const dir = join(dataDir, DATA_DIRECTORIES.learning.dir);
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name === NOTEBOOK_FILE)
    .map((entry) => join(entry.parentPath, entry.name))
    .toSorted();
}

type NotebookEntry = Extract<TableEntry, { kind: 'notebook' }>;
type LedgerEntry = Extract<TableEntry, { kind: 'ledger' }>;

interface NotebookRow {
  readonly rowid: number;
  readonly text: string;
}

function notebookRows(db: Database, table: string, entry: NotebookEntry): NotebookRow[] {
  const present = columnNames(db, table);
  if (!present.has(entry.textColumn) || !present.has(entry.typeColumn)) return [];
  return db
    .query<{ rowid: number; text: unknown }, [string]>(`SELECT rowid, "${entry.textColumn}" AS text FROM "${table}" WHERE "${entry.typeColumn}" = ?`)
    .all(entry.type)
    .flatMap((row) => (typeof row.text === 'string' ? [{ rowid: row.rowid, text: row.text }] : []));
}

/** What one data file holds about the contact, found before anything changes. */
interface FilePlan {
  readonly file: DataFileHandle;
  readonly unclassified: string[];
  readonly tables: { readonly table: string; readonly entry: TableEntry; readonly rowids: number[] }[];
  readonly notebooks: { readonly table: string; readonly entry: NotebookEntry; readonly rows: NotebookRow[] }[];
}

function planFile(file: DataFileHandle, contact: ContactKeys, keySet: ReadonlySet<string>): FilePlan {
  const db = openReadOnlyDatabase(file.path);
  try {
    const names = tableNames(db);
    const present = new Set(names);
    const plan: FilePlan = { file, unclassified: [], tables: [], notebooks: [] };
    for (const table of names) {
      const entry = inventoryEntry(table);
      if (!entry) {
        plan.unclassified.push(`${file.name}/${table}`);
        continue;
      }
      if (entry.kind === 'notebook') {
        const rows = notebookRows(db, table, entry).filter((row) => scrubNotebook(row.text, keySet).removed.length > 0);
        if (rows.length > 0) plan.notebooks.push({ table, entry, rows });
        continue;
      }
      const match = tableMatch(db, table, entry, present, contact);
      if (!match) continue;
      const rowids = db
        .query<{ rowid: number }, string[]>(`SELECT rowid FROM "${table}" WHERE ${match.sql}`)
        .all(...match.values)
        .map((row) => row.rowid);
      if (rowids.length > 0) plan.tables.push({ table, entry, rowids });
    }
    return plan;
  } finally {
    db.close();
  }
}

function rowsByRowid(db: Database, table: string, rowids: readonly number[]): ExportedRow[] {
  const rows: ExportedRow[] = [];
  for (let start = 0; start < rowids.length; start += ROWS_PER_STATEMENT) {
    const chunk = rowids.slice(start, start + ROWS_PER_STATEMENT);
    rows.push(...db.query<ExportedRow, number[]>(`SELECT * FROM "${table}" WHERE rowid IN (${placeholders(chunk)})`).all(...chunk));
  }
  return rows;
}

export function exportContact(options: { dataDir: string; phone: string; now?: number }): ContactExport {
  const { dataDir } = options;
  const contact = resolveContactKeys(dataDir, options.phone);
  const keySet = new Set(contact.keys);
  const tables: Record<string, Record<string, ExportedRow[]>> = {};
  const files: Record<string, readonly string[]> = {};
  const unclassified: string[] = [];
  for (const file of existingDataFiles(dataDir)) {
    const plan = planFile(file, contact, keySet);
    unclassified.push(...plan.unclassified);
    const db = openReadOnlyDatabase(file.path);
    try {
      const byTable: Record<string, ExportedRow[]> = {};
      for (const { table, rowids } of plan.tables) byTable[table] = rowsByRowid(db, table, rowids);
      if (Object.keys(byTable).length > 0) tables[file.name] = byTable;
    } finally {
      db.close();
    }
    for (const { table, rows } of plan.notebooks) {
      for (const row of rows) files[`${file.name}/${table}#${row.rowid}`] = scrubNotebook(row.text, keySet).removed;
    }
  }
  for (const path of notebookPaths(dataDir)) {
    const { removed } = scrubNotebook(readFileSync(path, 'utf8'), keySet);
    if (removed.length > 0) files[relative(dataDir, path)] = removed;
  }
  return {
    format: 'fable-whatsapp-contact-export',
    formatVersion: 1,
    exportedAt: options.now ?? Date.now(),
    contact: { phone: `+${contact.digits}`, keys: contact.keys },
    tables,
    files,
    sessionFiles: sessionFilesOf(dataDir, contact),
    unclassified,
  };
}

function openAudit(dataDir: string): Database {
  const db = openDatabase(existingDataFilePath(MAIN_FILE, dataDir));
  runMigrations(db, AUDIT_STORE, [
    {
      version: 1,
      name: 'erasure audit',
      up: (migrating) =>
        migrating.run(
          'CREATE TABLE IF NOT EXISTS data_subject_erasures (id TEXT PRIMARY KEY, contact_hash TEXT NOT NULL, erased_at INTEGER NOT NULL, status TEXT NOT NULL, rows_json TEXT NOT NULL)'
        ),
    },
  ]);
  return db;
}

function auditStarted(dataDir: string, id: string, contactHash: string, now: number): void {
  const db = openAudit(dataDir);
  try {
    db.query("INSERT INTO data_subject_erasures (id, contact_hash, erased_at, status, rows_json) VALUES (?, ?, ?, 'started', '{}')").run(id, contactHash, now);
  } finally {
    db.close();
  }
}

function auditDone(dataDir: string, id: string, rows: Record<string, number>): void {
  const db = openAudit(dataDir);
  try {
    db.query("UPDATE data_subject_erasures SET status = 'done', rows_json = ? WHERE id = ?").run(JSON.stringify(rows), id);
  } finally {
    db.close();
  }
}

function deleteRows(db: Database, table: string, rowids: readonly number[]): number {
  let changes = 0;
  for (let start = 0; start < rowids.length; start += ROWS_PER_STATEMENT) {
    const chunk = rowids.slice(start, start + ROWS_PER_STATEMENT);
    changes += db.query(`DELETE FROM "${table}" WHERE rowid IN (${placeholders(chunk)})`).run(...chunk).changes;
  }
  return changes;
}

/** A send still waiting goes to its failed state, with an event, so the outbox never picks it up. */
function failOpenSend(db: Database, table: string, entry: LedgerEntry, row: { rowid: number; id: string; state: string }, now: number): void {
  const { open } = entry;
  if (!open.states.includes(row.state)) return;
  if (columnNames(db, table).has('updated_at')) {
    db.query(`UPDATE "${table}" SET "${open.stateColumn}" = ?, updated_at = ? WHERE rowid = ?`).run(open.failedState, now, row.rowid);
  } else {
    db.query(`UPDATE "${table}" SET "${open.stateColumn}" = ? WHERE rowid = ?`).run(open.failedState, row.rowid);
  }
  if (tableNames(db).includes(open.events)) {
    db.query(`INSERT INTO "${open.events}" (id, intent_id, from_state, to_state, reason, created_at) VALUES (?, ?, ?, ?, 'contact_erased', ?)`)
      .run(randomUUID(), row.id, row.state, open.failedState, now);
  }
}

function wipeLedger(db: Database, table: string, entry: LedgerEntry, rowids: readonly number[], marker: string, now: number): number {
  let wiped = 0;
  const sets = [`"${entry.keyColumn}" = ?`, `"${entry.sourceColumn}" = ?`, ...entry.textColumns.map((column) => `"${column}" = ?`)].join(', ');
  for (const rowid of rowids) {
    const row = db
      .query<{ id: string; state: string }, [number]>(`SELECT "${entry.idColumn}" AS id, "${entry.open.stateColumn}" AS state FROM "${table}" WHERE rowid = ?`)
      .get(rowid);
    if (!row) continue;
    failOpenSend(db, table, entry, { rowid, ...row }, now);
    // The source id embeds the chat JID; the row id keeps it unique once the JID is gone.
    db.query(`UPDATE "${table}" SET ${sets} WHERE rowid = ?`).run(marker, `${marker}:${row.id}`, ...entry.textColumns.map(() => ERASED_TEXT), rowid);
    wiped += 1;
  }
  return wiped;
}

interface Tally {
  readonly removed: Record<string, number>;
  readonly wiped: Record<string, number>;
  readonly kept: Record<string, number>;
}

function applyPlan(plan: FilePlan, keySet: ReadonlySet<string>, marker: string, now: number, tally: Tally): void {
  const db = openDatabase(plan.file.path);
  try {
    db.transaction(() => {
      for (const { table, entry, rowids } of plan.tables) {
        const label = `${plan.file.name}/${table}`;
        if (entry.kind === 'contact') tally.removed[label] = deleteRows(db, table, rowids);
        else if (entry.kind === 'ledger') tally.wiped[label] = wipeLedger(db, table, entry, rowids, marker, now);
        else if (entry.kind === 'suppression') tally.kept[label] = rowids.length;
      }
      for (const { table, entry, rows } of plan.notebooks) {
        for (const row of rows) {
          db.query(`UPDATE "${table}" SET "${entry.textColumn}" = ? WHERE rowid = ?`).run(scrubNotebook(row.text, keySet).text, row.rowid);
        }
        tally.wiped[`${plan.file.name}/${table}`] = rows.length;
      }
    }).immediate();
  } finally {
    db.close();
  }
}

/**
 * Deletes every row about the contact, keeps send ledger rows with the text and number taken out
 * (failing sends still waiting), keeps opt-outs, takes the contact out of the learning notebook,
 * removes the contact's session key files and writes an audit row with the number's hash. It holds
 * the session lease, so it refuses while an agent is running; stop the agent first.
 */
export function eraseContact(options: { dataDir: string; phone: string; now?: number; beforeFile?: (name: string) => void }): ErasureResult {
  const { dataDir } = options;
  const now = options.now ?? Date.now();
  const contact = resolveContactKeys(dataDir, options.phone);
  const keySet = new Set(contact.keys);
  const contactHash = createHash('sha256').update(contact.digits).digest('hex');
  const marker = `erased:${contactHash.slice(0, 16)}`;
  const tally: Tally = { removed: {}, wiped: {}, kept: {} };
  const ownership = SessionOwnership.acquire(join(dataDir, DATA_DIRECTORIES.session.dir));
  try {
    const plans = existingDataFiles(dataDir).map((file) => planFile(file, contact, keySet));
    const notebooks = notebookPaths(dataDir).flatMap((path) => {
      const scrub = scrubNotebook(readFileSync(path, 'utf8'), keySet);
      return scrub.removed.length > 0 ? [{ path, text: scrub.text }] : [];
    });
    const sessionFiles = sessionFilesOf(dataDir, contact);
    const found = plans.some((plan) => plan.tables.length > 0 || plan.notebooks.length > 0) || notebooks.length > 0 || sessionFiles.length > 0;
    if (!found) throw new Error(`No data found for +${contact.digits}; nothing was erased`);

    const auditId = randomUUID();
    auditStarted(dataDir, auditId, contactHash, now);
    for (const plan of plans) {
      options.beforeFile?.(plan.file.name);
      applyPlan(plan, keySet, marker, now, tally);
    }
    for (const { path, text } of notebooks) writeFileSync(path, text);
    if (notebooks.length > 0) tally.wiped[DATA_DIRECTORIES.learning.dir] = notebooks.length;
    for (const name of sessionFiles) rmSync(join(dataDir, DATA_DIRECTORIES.session.dir, name), { force: true });
    if (sessionFiles.length > 0) tally.removed[DATA_DIRECTORIES.session.dir] = sessionFiles.length;
    auditDone(dataDir, auditId, { ...tally.removed, ...tally.wiped });
    return { contactHash, ...tally, unclassified: plans.flatMap((plan) => plan.unclassified) };
  } finally {
    ownership.release();
  }
}
