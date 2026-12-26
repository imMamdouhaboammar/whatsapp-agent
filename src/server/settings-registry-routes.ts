/**
 * Owner routes for the layered typed runtime settings registry (#928).
 */
import type { Context, Hono } from 'hono';
import { MediaTooLargeError, readRequestBodyTextWithCap } from '../agent/media-bounds';
import {
  SETTINGS_GROUPS,
  SettingLockedError,
  SettingValidationError,
  UnknownSettingError,
  getSettingDefinition,
  isSettingGroup,
  isSettingLayer,
  type SettingLayer,
  type SettingValue,
} from '../domain/settings-registry';
import { isRecord } from '../domain/sqlite-values';
import type { ApiDependencies } from './api';

export type SettingsRegistryRouteDeps = Pick<ApiDependencies, 'memoryStore'>;

const MAX_BODY_BYTES = 4096;
const ALLOWED_UPDATE_KEYS = new Set(['value', 'layer', 'locked']);

function isSettingValue(value: unknown): value is SettingValue {
  return typeof value === 'boolean' || typeof value === 'number' || typeof value === 'string';
}

function handleSettingError(c: Context, error: unknown): Response {
  if (error instanceof UnknownSettingError) {
    return c.json({ error: error.message, code: error.code }, 404);
  }
  if (error instanceof SettingValidationError) {
    return c.json({ error: error.message, code: error.code }, 400);
  }
  if (error instanceof SettingLockedError) {
    return c.json({ error: error.message, code: error.code, lockedByLayer: error.lockedByLayer }, 409);
  }
  throw error;
}

export function registerSettingsRegistryRoutes(
  app: Hono,
  deps: SettingsRegistryRouteDeps,
  isOwnerAllowed: (c: Context) => boolean,
): void {
  app.get('/api/settings-registry', (c) => {
    const groupParam = c.req.query('group');
    if (groupParam !== undefined && !isSettingGroup(groupParam)) {
      return c.json({ error: `Unknown settings group: ${groupParam}` }, 400);
    }
    const store = deps.memoryStore.getSettingsRegistryStore();
    const groups = groupParam === undefined
      ? SETTINGS_GROUPS
      : SETTINGS_GROUPS.filter((group) => group.id === groupParam);
    const settings = store.list(groupParam);
    c.header('Cache-Control', 'no-store');
    return c.json({ groups, settings });
  });

  app.put('/api/settings-registry/:key', async (c) => {
    if (!isOwnerAllowed(c)) {
      return c.json({ error: 'Verified dashboard owner session required' }, 401);
    }
    const key = c.req.param('key');
    let parsed: unknown;
    try {
      parsed = JSON.parse(await readRequestBodyTextWithCap(c.req.raw, MAX_BODY_BYTES));
    } catch (error) {
      return c.json({ error: 'Invalid setting update request' }, error instanceof MediaTooLargeError ? 413 : 400);
    }
    if (!isRecord(parsed) || Object.keys(parsed).some((field) => !ALLOWED_UPDATE_KEYS.has(field))) {
      return c.json({ error: 'Only value, layer, and locked fields are accepted' }, 400);
    }
    if (!('value' in parsed) || !isSettingValue(parsed.value)) {
      return c.json({ error: 'value must be a boolean, number, or string' }, 400);
    }
    let layer: SettingLayer | undefined;
    if (parsed.layer !== undefined) {
      if (!isSettingLayer(parsed.layer)) {
        return c.json({ error: 'layer must be default or business' }, 400);
      }
      layer = parsed.layer;
    }
    if (parsed.locked !== undefined && typeof parsed.locked !== 'boolean') {
      return c.json({ error: 'locked must be a boolean' }, 400);
    }

    try {
      const store = deps.memoryStore.getSettingsRegistryStore();
      const definition = getSettingDefinition(key);
      const resolved = store.set({
        key,
        layer,
        value: parsed.value,
        locked: parsed.locked,
        updatedBy: 'owner',
      });
      c.header('Cache-Control', 'no-store');
      return c.json({ setting: { definition, resolved } });
    } catch (error) {
      return handleSettingError(c, error);
    }
  });

  app.delete('/api/settings-registry/:key', (c) => {
    if (!isOwnerAllowed(c)) {
      return c.json({ error: 'Verified dashboard owner session required' }, 401);
    }
    const key = c.req.param('key');
    const layerParam = c.req.query('layer');
    let layer: SettingLayer = 'business';
    if (layerParam !== undefined) {
      if (!isSettingLayer(layerParam)) {
        return c.json({ error: 'layer must be default or business' }, 400);
      }
      layer = layerParam;
    }
    try {
      const store = deps.memoryStore.getSettingsRegistryStore();
      const definition = getSettingDefinition(key);
      const resolved = store.clear(key, layer);
      c.header('Cache-Control', 'no-store');
      return c.json({ setting: { definition, resolved } });
    } catch (error) {
      return handleSettingError(c, error);
    }
  });
}
