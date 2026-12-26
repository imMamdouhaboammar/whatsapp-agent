/**
 * Durable SQLite store for the layered runtime settings registry (#928).
 */
import type { Database } from 'bun:sqlite';
import { runMigrations } from '../persistence/sqlite/migrations';
import {
  getSettingDefinition,
  isSettingLayer,
  listSettingDefinitions,
  resolveSetting,
  assertSettingWritable,
  validateSettingValue,
  type ResolvedSetting,
  type ResolvedSettingSnapshot,
  type SettingGroup,
  type SettingLayer,
  type SettingLayerEntry,
  type SettingValue,
} from './settings-registry';
import {
  readNullableSqliteText,
  readSqliteNumber,
  readSqliteRow,
  readSqliteText,
  sqliteTransaction,
} from './sqlite-values';

export interface SetSettingInput {
  key: string;
  layer?: SettingLayer;
  value: SettingValue;
  locked?: boolean;
  updatedBy?: string;
}

function entryFromRow(raw: unknown): SettingLayerEntry {
  const row = readSqliteRow(raw);
  const key = readSqliteText(row, 'key');
  const layerRaw = readSqliteText(row, 'layer');
  if (!isSettingLayer(layerRaw)) {
    throw new Error(`Invalid settings layer in runtime_settings: ${layerRaw}`);
  }
  const valueJson = readSqliteText(row, 'value_json');
  const parsed: unknown = JSON.parse(valueJson);
  const definition = getSettingDefinition(key);
  const value = validateSettingValue(definition, parsed);
  const locked = readSqliteNumber(row, 'locked') === 1;
  const updatedAt = readSqliteNumber(row, 'updated_at');
  const updatedBy = readNullableSqliteText(row, 'updated_by');
  return { key, layer: layerRaw, value, locked, updatedAt, updatedBy };
}

export class SettingsRegistryStore {
  constructor(private readonly db: Database) {
    runMigrations(this.db, 'domain.settings_registry', [
      {
        version: 1,
        name: 'baseline',
        up: () => {
          this.db.run(`
            CREATE TABLE IF NOT EXISTS runtime_settings (
              key TEXT NOT NULL,
              layer TEXT NOT NULL CHECK (layer IN ('default', 'business')),
              value_json TEXT NOT NULL,
              locked INTEGER NOT NULL DEFAULT 0 CHECK (locked IN (0, 1)),
              updated_at INTEGER NOT NULL,
              updated_by TEXT,
              PRIMARY KEY (key, layer)
            )
          `);
        },
      },
    ]);
  }

  getEntries(key: string): SettingLayerEntry[] {
    const rows = this.db
      .query('SELECT key, layer, value_json, locked, updated_at, updated_by FROM runtime_settings WHERE key = ?')
      .all(key);
    return rows.map(entryFromRow);
  }

  resolve(key: string): ResolvedSetting {
    const definition = getSettingDefinition(key);
    return resolveSetting(definition, this.getEntries(key));
  }

  list(group?: SettingGroup): ResolvedSettingSnapshot[] {
    const rows = this.db
      .query('SELECT key, layer, value_json, locked, updated_at, updated_by FROM runtime_settings')
      .all();
    const byKey = new Map<string, SettingLayerEntry[]>();
    for (const raw of rows) {
      const row = readSqliteRow(raw);
      const key = readSqliteText(row, 'key');
      const definition = listSettingDefinitions().find((item) => item.key === key);
      if (!definition) continue;
      const entry = entryFromRow(raw);
      const existing = byKey.get(key) ?? [];
      existing.push(entry);
      byKey.set(key, existing);
    }

    return listSettingDefinitions(group).map((definition) => ({
      definition,
      resolved: resolveSetting(definition, byKey.get(definition.key) ?? []),
    }));
  }

  set(input: SetSettingInput, now = Date.now()): ResolvedSetting {
    const definition = getSettingDefinition(input.key);
    const layer = input.layer ?? 'business';
    const validated = validateSettingValue(definition, input.value);
    const nextLocked = input.locked;

    return sqliteTransaction(this.db, 'immediate', () => {
      const existing = this.getEntries(definition.key);
      assertSettingWritable(definition.key, existing, layer, nextLocked);
      const lockedFlag = nextLocked === undefined ? false : nextLocked;
      this.db
        .query(
          `INSERT INTO runtime_settings (key, layer, value_json, locked, updated_at, updated_by)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(key, layer) DO UPDATE SET
             value_json = excluded.value_json,
             locked = excluded.locked,
             updated_at = excluded.updated_at,
             updated_by = excluded.updated_by`,
        )
        .run(
          definition.key,
          layer,
          JSON.stringify(validated),
          lockedFlag ? 1 : 0,
          now,
          input.updatedBy ?? null,
        );
      return resolveSetting(definition, this.getEntries(definition.key));
    });
  }

  clear(key: string, layer: SettingLayer = 'business'): ResolvedSetting {
    const definition = getSettingDefinition(key);
    return sqliteTransaction(this.db, 'immediate', () => {
      const existing = this.getEntries(definition.key);
      assertSettingWritable(definition.key, existing, layer, undefined);
      this.db.query('DELETE FROM runtime_settings WHERE key = ? AND layer = ?').run(definition.key, layer);
      return resolveSetting(definition, this.getEntries(definition.key));
    });
  }
}
