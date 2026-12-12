/**
 * #248: writes each SQLite file in a data directory as a readable SQL script (schema, then rows), so an
 * upgrade fixture can be reviewed in a diff and rebuilt in a test.
 *
 *   bun scripts/dump-sqlite-fixture.ts <data-dir> <out-dir> "<header line>"
 *
 * FTS shadow tables are left out: creating the virtual table makes them again.
 */
import { openReadOnlyDatabase } from '../src/persistence/sqlite/datastore';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

type MasterRow = { type: string; name: string; tbl_name: string; sql: string | null };
const FTS_SHADOW_SUFFIXES = ['_data', '_idx', '_content', '_docsize', '_config'];
/** Rows go in before indexes, triggers and views, so restoring a fixture fires no trigger. */
const AFTER_ROWS = ['index', 'trigger', 'view'];

const quoteName = (name: string) => `"${name.replaceAll('"', '""')}"`;

function literal(value: unknown): string {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'bigint') return String(value);
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : value > 0 ? '9e999' : '-9e999';
  if (value instanceof Uint8Array) return `X'${Buffer.from(value).toString('hex')}'`;
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return `'${text.replaceAll("'", "''")}'`;
}

export function dumpDatabase(path: string, header: string): string {
  // safeIntegers keeps a 64-bit INTEGER exact instead of rounding it to a double.
  const db = openReadOnlyDatabase(path, { safeIntegers: true });
  try {
    const objects = db.query<MasterRow, []>(
      "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY rowid"
    ).all();
    const virtual = objects.filter((row) => row.sql?.startsWith('CREATE VIRTUAL TABLE')).map((row) => row.name);
    const kept = objects.filter((row) => !virtual.some((name) => FTS_SHADOW_SUFFIXES.some((suffix) => row.name === `${name}${suffix}`)));
    const lines = [`-- ${header}`, 'PRAGMA foreign_keys = OFF;', 'BEGIN;'];
    const tables = kept.filter((candidate) => candidate.type === 'table');
    for (const row of tables) lines.push(`${row.sql};`);
    for (const row of tables.filter((candidate) => !virtual.includes(candidate.name))) {
      for (const record of db.query<Record<string, unknown>, []>(`SELECT * FROM ${quoteName(row.name)}`).all()) {
        const columns = Object.keys(record).map(quoteName).join(', ');
        lines.push(`INSERT INTO ${quoteName(row.name)} (${columns}) VALUES (${Object.values(record).map(literal).join(', ')});`);
      }
    }
    for (const type of AFTER_ROWS) {
      for (const row of kept.filter((candidate) => candidate.type === type)) lines.push(`${row.sql};`);
    }
    lines.push('COMMIT;', '');
    return lines.join('\n');
  } finally {
    db.close();
  }
}

if (import.meta.main) {
  const [dataDir, outDir, header] = process.argv.slice(2);
  if (!dataDir || !outDir || !header) throw new Error('Usage: bun scripts/dump-sqlite-fixture.ts <data-dir> <out-dir> "<header line>"');
  mkdirSync(outDir, { recursive: true });
  for (const file of readdirSync(dataDir).filter((name) => /\.(?:sqlite|db)$/.test(name)).toSorted()) {
    writeFileSync(join(outDir, `${file}.sql`), dumpDatabase(join(dataDir, file), header));
  }
}
