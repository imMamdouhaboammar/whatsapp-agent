import { describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { Hono } from 'hono';
import {
  SETTINGS_GROUPS,
  SETTINGS_REGISTRY,
  SettingLockedError,
  SettingValidationError,
  UnknownSettingError,
  getSettingDefinition,
  listSettingDefinitions,
  resolveSetting,
  validateSettingValue,
} from '../src/domain/settings-registry';
import { SettingsRegistryStore } from '../src/domain/settings-registry-store';
import { registerSettingsRegistryRoutes } from '../src/server/settings-registry-routes';
import { MemoryStore } from '../src/domain/memory-store';
import { isRecord } from '../src/domain/sqlite-values';

function createMemoryDb(): Database {
  return new Database(':memory:');
}

function buildApp(ownerAllowed = true) {
  const memoryStore = new MemoryStore({ dbPath: ':memory:' });
  const app = new Hono();
  registerSettingsRegistryRoutes(app, { memoryStore }, () => ownerAllowed);
  return { app, memoryStore };
}

async function readJsonObject(response: Response): Promise<Record<string, unknown>> {
  const body: unknown = await response.json();
  if (!isRecord(body)) throw new Error('Expected JSON object response');
  return body;
}

describe('settings registry (#928)', () => {
  describe('schema and guardrail exclusions', () => {
    it('declares every setting once with unique keys, group, labels, and valid defaults', () => {
      const seen = new Set<string>();
      const groupIds = new Set(SETTINGS_GROUPS.map((group) => group.id));

      expect(SETTINGS_REGISTRY.length).toBeGreaterThan(0);
      for (const definition of SETTINGS_REGISTRY) {
        expect(seen.has(definition.key)).toBe(false);
        seen.add(definition.key);
        expect(groupIds.has(definition.group)).toBe(true);
        expect(definition.label.en.trim().length).toBeGreaterThan(0);
        expect(definition.label.ar.trim().length).toBeGreaterThan(0);
        expect(definition.description.en.trim().length).toBeGreaterThan(0);
        expect(definition.description.ar.trim().length).toBeGreaterThan(0);
        expect(() => validateSettingValue(definition, definition.defaultValue)).not.toThrow();
      }
    });

    it('keeps guardrail constants out of the registry', () => {
      const forbiddenPatterns = [
        /send[-_]?ledger/i,
        /rate[-_]?limit/i,
        /max[-_]?messages[-_]?per[-_]?minute/i,
        /fail[-_]?closed/i,
        /unpriced[-_]?policy/i,
        /hard[-_]?stop/i,
        /claim[-_]?gate/i,
        /credential/i,
        /ssrf/i,
        /approval[-_]?default/i,
        /never[-_]?claim[-_]?human/i,
        /timing[-_]?safe/i,
      ];

      for (const definition of SETTINGS_REGISTRY) {
        for (const pattern of forbiddenPatterns) {
          expect(pattern.test(definition.key)).toBe(false);
        }
      }
    });

    it('filters definitions by group', () => {
      const budgetDefs = listSettingDefinitions('budgets');
      expect(budgetDefs.length).toBeGreaterThan(0);
      expect(budgetDefs.every((def) => def.group === 'budgets')).toBe(true);
    });
  });

  describe('layered resolution and bounds enforcement', () => {
    it('resolves the declared default when no layer entries exist', () => {
      const def = getSettingDefinition('budgets.defaultWarnPercent');
      const resolved = resolveSetting(def, []);
      expect(resolved.value).toBe(80);
      expect(resolved.source).toBe('default');
      expect(resolved.locked).toBe(false);
    });

    it('resolves business layer over default layer', () => {
      const resolved = resolveSetting('budgets.defaultWarnPercent', [
        { key: 'budgets.defaultWarnPercent', layer: 'default', value: 70, locked: false },
        { key: 'budgets.defaultWarnPercent', layer: 'business', value: 90, locked: false },
      ]);
      expect(resolved.value).toBe(90);
      expect(resolved.source).toBe('business');
      expect(resolved.locked).toBe(false);
    });

    it('rejects out-of-bounds numbers, floats for integers, invalid enums, and wrong types', () => {
      expect(() =>
        resolveSetting('budgets.defaultWarnPercent', [
          { key: 'budgets.defaultWarnPercent', layer: 'business', value: 101, locked: false },
        ]),
      ).toThrow(SettingValidationError);

      expect(() =>
        resolveSetting('budgets.defaultWarnPercent', [
          { key: 'budgets.defaultWarnPercent', layer: 'business', value: 0, locked: false },
        ]),
      ).toThrow(SettingValidationError);

      expect(() =>
        resolveSetting('budgets.defaultWarnPercent', [
          { key: 'budgets.defaultWarnPercent', layer: 'business', value: 75.5, locked: false },
        ]),
      ).toThrow(SettingValidationError);

      expect(() =>
        resolveSetting('assistant.presenceMode', [
          { key: 'assistant.presenceMode', layer: 'business', value: 'ghost_mode', locked: false },
        ]),
      ).toThrow(SettingValidationError);

      expect(() =>
        resolveSetting('assistant.simulateTypingDelay', [
          { key: 'assistant.simulateTypingDelay', layer: 'business', value: 'yes', locked: false },
        ]),
      ).toThrow(SettingValidationError);

      expect(() => resolveSetting('does.not.exist', [])).toThrow(UnknownSettingError);
    });

    it('prevents a higher layer from overriding a locked default entry on resolve', () => {
      const resolved = resolveSetting('agenda.defaultSlotDurationMinutes', [
        { key: 'agenda.defaultSlotDurationMinutes', layer: 'default', value: 45, locked: true },
        { key: 'agenda.defaultSlotDurationMinutes', layer: 'business', value: 15, locked: false },
      ]);
      expect(resolved.value).toBe(45);
      expect(resolved.source).toBe('default');
      expect(resolved.locked).toBe(true);
    });
  });

  describe('SQLite store lock enforcement and persistence', () => {
    it('enforces locks across layers and requires explicit unlock before mutation', () => {
      const db = createMemoryDb();
      const store = new SettingsRegistryStore(db);

      const locked = store.set({
        key: 'budgets.defaultWarnPercent',
        layer: 'business',
        value: 85,
        locked: true,
        updatedBy: 'owner',
      });
      expect(locked.value).toBe(85);
      expect(locked.locked).toBe(true);
      expect(locked.source).toBe('business');

      // Lower layer cannot override a locked business value.
      expect(() =>
        store.set({
          key: 'budgets.defaultWarnPercent',
          layer: 'default',
          value: 50,
        }),
      ).toThrow(SettingLockedError);

      // Same layer cannot overwrite while locked without explicitly unlocking.
      expect(() =>
        store.set({
          key: 'budgets.defaultWarnPercent',
          layer: 'business',
          value: 60,
        }),
      ).toThrow(SettingLockedError);

      // Cannot clear a locked entry.
      expect(() => store.clear('budgets.defaultWarnPercent', 'business')).toThrow(SettingLockedError);

      // Explicit unlock releases the lock and applies the new value.
      const unlocked = store.set({
        key: 'budgets.defaultWarnPercent',
        layer: 'business',
        value: 65,
        locked: false,
      });
      expect(unlocked.value).toBe(65);
      expect(unlocked.locked).toBe(false);

      // Reset clears the override back to declared default.
      const cleared = store.clear('budgets.defaultWarnPercent', 'business');
      expect(cleared.value).toBe(80);
      expect(cleared.source).toBe('default');
    });

    it('rejects business write when default layer is locked', () => {
      const db = createMemoryDb();
      const store = new SettingsRegistryStore(db);

      store.set({
        key: 'assistant.replyDelayMaxSeconds',
        layer: 'default',
        value: 30,
        locked: true,
      });

      expect(() =>
        store.set({
          key: 'assistant.replyDelayMaxSeconds',
          layer: 'business',
          value: 120,
        }),
      ).toThrow(SettingLockedError);
    });

    it('returns full snapshots with metadata from the store', () => {
      const db = createMemoryDb();
      const store = new SettingsRegistryStore(db);
      store.set({ key: 'assistant.simulateTypingDelay', value: false });

      const list = store.list('assistant');
      expect(list.length).toBeGreaterThan(0);
      const item = list.find((entry) => entry.definition.key === 'assistant.simulateTypingDelay');
      expect(item?.resolved.value).toBe(false);
      expect(item?.resolved.source).toBe('business');
    });
  });

  describe('HTTP routes', () => {
    it('lists metadata and resolved settings and filters by group', async () => {
      const { app } = buildApp();
      const all = await app.request('/api/settings-registry');
      expect(all.status).toBe(200);
      const allBody = await readJsonObject(all);
      expect(Array.isArray(allBody.groups) ? allBody.groups.length : -1).toBe(SETTINGS_GROUPS.length);
      expect(Array.isArray(allBody.settings) ? allBody.settings.length : -1).toBe(SETTINGS_REGISTRY.length);

      const filtered = await app.request('/api/settings-registry?group=budgets');
      expect(filtered.status).toBe(200);
      const filteredBody = await readJsonObject(filtered);
      const items = Array.isArray(filteredBody.settings) ? filteredBody.settings : [];
      expect(items.length).toBeGreaterThan(0);
      expect(
        items.every((entry: unknown) =>
          isRecord(entry) && isRecord(entry.definition) && entry.definition.group === 'budgets'),
      ).toBe(true);

      const badGroup = await app.request('/api/settings-registry?group=nonexistent');
      expect(badGroup.status).toBe(400);
    });

    it('updates, rejects bounds/locks, resets, and checks owner auth', async () => {
      const { app } = buildApp(true);

      const outOfBounds = await app.request('/api/settings-registry/budgets.defaultWarnPercent', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ value: 500 }),
      });
      expect(outOfBounds.status).toBe(400);

      const unknown = await app.request('/api/settings-registry/unknown.key', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ value: 1 }),
      });
      expect(unknown.status).toBe(404);

      const lockRes = await app.request('/api/settings-registry/budgets.defaultWarnPercent', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ value: 75, locked: true }),
      });
      expect(lockRes.status).toBe(200);
      const lockBody = await readJsonObject(lockRes);
      const lockedResolved = isRecord(lockBody.setting) && isRecord(lockBody.setting.resolved)
        ? lockBody.setting.resolved
        : undefined;
      expect(lockedResolved?.value).toBe(75);
      expect(lockedResolved?.locked).toBe(true);

      const blockedOverride = await app.request('/api/settings-registry/budgets.defaultWarnPercent', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ layer: 'default', value: 50 }),
      });
      expect(blockedOverride.status).toBe(409);

      const blockedReset = await app.request('/api/settings-registry/budgets.defaultWarnPercent', {
        method: 'DELETE',
      });
      expect(blockedReset.status).toBe(409);

      const unlockRes = await app.request('/api/settings-registry/budgets.defaultWarnPercent', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ value: 75, locked: false }),
      });
      expect(unlockRes.status).toBe(200);

      const resetRes = await app.request('/api/settings-registry/budgets.defaultWarnPercent', {
        method: 'DELETE',
      });
      expect(resetRes.status).toBe(200);
      const resetBody = await readJsonObject(resetRes);
      const resetResolved = isRecord(resetBody.setting) && isRecord(resetBody.setting.resolved)
        ? resetBody.setting.resolved
        : undefined;
      expect(resetResolved?.value).toBe(80);
      expect(resetResolved?.source).toBe('default');

      const denied = buildApp(false);
      const unauth = await denied.app.request('/api/settings-registry/budgets.defaultWarnPercent', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ value: 70 }),
      });
      expect(unauth.status).toBe(401);
    });
  });
});
