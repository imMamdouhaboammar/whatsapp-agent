import { useCallback, useEffect, useState } from 'react';
import { Lock, RotateCcw, Unlock } from 'lucide-react';
import {
  array,
  boolean,
  fields,
  oneOf,
  optional,
  optionalNumber,
  optionalString,
  record,
  string,
  type ResponseContract,
} from '../api/response-contract-primitives';
import { useLocale } from '../locale-context';

export type SettingLayer = 'default' | 'business';
export type SettingValueType = 'boolean' | 'integer' | 'number' | 'string' | 'enum';
export type SettingValue = boolean | number | string;

export interface SettingLabelDto {
  en: string;
  ar: string;
}

export interface SettingOptionDto {
  value: string;
  label: SettingLabelDto;
}

export interface SettingGroupDto {
  id: string;
  label: SettingLabelDto;
  description: SettingLabelDto;
}

export interface SettingDefinitionDto {
  key: string;
  group: string;
  type: SettingValueType;
  defaultValue: SettingValue;
  label: SettingLabelDto;
  description: SettingLabelDto;
  min?: number;
  max?: number;
  maxLength?: number;
  options?: SettingOptionDto[];
}

export interface ResolvedSettingDto {
  key: string;
  value: SettingValue;
  source: SettingLayer;
  locked: boolean;
}

export interface RegistrySettingSnapshotDto {
  definition: SettingDefinitionDto;
  resolved: ResolvedSettingDto;
}

interface RegistrySettingsGroupViewProps {
  group: SettingGroupDto;
  settings: RegistrySettingSnapshotDto[];
  busyKey: string | null;
  onUpdate: (key: string, value: SettingValue, locked?: boolean) => void;
  onReset: (key: string) => void;
}

function localized(label: SettingLabelDto, language: 'ar' | 'en'): string {
  return language === 'ar' ? label.ar : label.en;
}

function SettingControl({
  item,
  disabled,
  language,
  onCommit,
}: {
  item: RegistrySettingSnapshotDto;
  disabled: boolean;
  language: 'ar' | 'en';
  onCommit: (value: SettingValue) => void;
}) {
  const { definition, resolved } = item;
  const controlId = `wa-reg-${definition.key}`;

  if (definition.type === 'boolean') {
    const checked = resolved.value === true;
    return (
      <input
        id={controlId}
        type="checkbox"
        role="switch"
        aria-checked={checked}
        checked={checked}
        disabled={disabled}
        onChange={(event) => onCommit(event.target.checked)}
      />
    );
  }

  if (definition.type === 'enum') {
    return (
      <select
        id={controlId}
        value={String(resolved.value)}
        disabled={disabled}
        onChange={(event) => onCommit(event.target.value)}
      >
        {(definition.options ?? []).map((option) => (
          <option key={option.value} value={option.value}>
            {localized(option.label, language)}
          </option>
        ))}
      </select>
    );
  }

  if (definition.type === 'integer' || definition.type === 'number') {
    return (
      <input
        id={controlId}
        dir="ltr"
        type="number"
        min={definition.min}
        max={definition.max}
        step={definition.type === 'integer' ? 1 : 'any'}
        defaultValue={String(resolved.value)}
        key={`${definition.key}:${String(resolved.value)}`}
        disabled={disabled}
        onBlur={(event) => {
          const parsed = definition.type === 'integer'
            ? Math.trunc(Number(event.target.value))
            : Number(event.target.value);
          if (Number.isFinite(parsed) && parsed !== resolved.value) {
            onCommit(parsed);
          }
        }}
      />
    );
  }

  return (
    <input
      id={controlId}
      dir="auto"
      type="text"
      maxLength={definition.maxLength}
      defaultValue={String(resolved.value)}
      key={`${definition.key}:${String(resolved.value)}`}
      disabled={disabled}
      onBlur={(event) => {
        const next = event.target.value.trim();
        if (next.length > 0 && next !== resolved.value) {
          onCommit(next);
        }
      }}
    />
  );
}

/**
 * Pure metadata-driven renderer for any settings registry group (#928).
 * Contains zero setting-specific field names or hardcoded labels.
 */
export function RegistrySettingsGroupView({
  group,
  settings,
  busyKey,
  onUpdate,
  onReset,
}: RegistrySettingsGroupViewProps) {
  const { language, tr } = useLocale();
  return (
    <section className="wa-ps-card" aria-labelledby={`wa-reg-group-${group.id}`}>
      <div className="wa-ps-card-head">
        <div>
          <h2 id={`wa-reg-group-${group.id}`}>{localized(group.label, language)}</h2>
          <p>{localized(group.description, language)}</p>
        </div>
      </div>
      <div className="wa-ps-section-body">
        {settings.map((item) => {
          const { definition, resolved } = item;
          const busy = busyKey === definition.key;
          const disabled = busy || resolved.locked;
          const sourceLabel = resolved.source === 'business'
            ? tr('النشاط', 'Business')
            : tr('افتراضي', 'Default');
          const boundsHint = definition.min !== undefined && definition.max !== undefined
            ? `${definition.min}–${definition.max}`
            : undefined;
          return (
            <div className="wa-ps-detail-row" key={definition.key} data-setting-key={definition.key}>
              <div className="wa-ps-general-copy">
                <label htmlFor={`wa-reg-${definition.key}`}>
                  {localized(definition.label, language)}
                </label>
                <small>
                  {localized(definition.description, language)}
                  {boundsHint ? ` (${boundsHint})` : ''}
                </small>
                <div className="wa-ps-field-meta">
                  <span>{sourceLabel}</span>
                  {resolved.locked && (
                    <span>{tr('مقفول', 'Locked')}</span>
                  )}
                </div>
              </div>
              <div className="wa-ps-header-actions">
                <SettingControl
                  item={item}
                  disabled={disabled}
                  language={language}
                  onCommit={(value) => onUpdate(definition.key, value, resolved.locked)}
                />
                <button
                  type="button"
                  className="wa-ps-button wa-ps-button-quiet"
                  disabled={busy}
                  aria-label={resolved.locked ? tr('إلغاء القفل', 'Unlock') : tr('قفل القيمة', 'Lock')}
                  onClick={() => onUpdate(definition.key, resolved.value, !resolved.locked)}
                >
                  {resolved.locked ? <Unlock size={14} aria-hidden="true" /> : <Lock size={14} aria-hidden="true" />}
                </button>
                {resolved.source === 'business' && !resolved.locked && (
                  <button
                    type="button"
                    className="wa-ps-button wa-ps-button-quiet"
                    disabled={busy}
                    aria-label={tr('استعادة الافتراضي', 'Reset to default')}
                    onClick={() => onReset(definition.key)}
                  >
                    <RotateCcw size={14} aria-hidden="true" />
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

interface SettingsRegistryResponse {
  groups: SettingGroupDto[];
  settings: RegistrySettingSnapshotDto[];
}

const isSettingValue: ResponseContract<SettingValue> = (value): value is SettingValue =>
  typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value)) || typeof value === 'string';

const labelContract = fields({ en: string, ar: string });
const groupContract = fields({ id: string, label: labelContract, description: labelContract });
const settingContract = fields({
  definition: fields({
    key: string,
    group: string,
    type: oneOf('boolean', 'integer', 'number', 'string', 'enum'),
    defaultValue: isSettingValue,
    label: labelContract,
    description: labelContract,
    min: optionalNumber,
    max: optionalNumber,
    maxLength: optionalNumber,
    options: optional(array(fields({ value: string, label: labelContract }))),
  }),
  resolved: fields({
    key: string,
    value: isSettingValue,
    source: oneOf('default', 'business'),
    locked: boolean,
  }),
});
const registryResponseContract = fields({
  groups: array(groupContract),
  settings: array(settingContract),
});
const singleSettingContract = fields({ setting: settingContract });
const errorPayloadContract = fields({ error: optionalString });

/**
 * Loads runtime settings metadata and resolved values from /api/settings-registry
 * and renders each group generically from the registry.
 */
export function RegistrySettingsPanel({ groupId }: { groupId?: string }) {
  const { tr } = useLocale();
  const [data, setData] = useState<SettingsRegistryResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const query = groupId ? `?group=${encodeURIComponent(groupId)}` : '';
      const response = await fetch(`/api/settings-registry${query}`);
      if (!response.ok) throw new Error('load_failed');
      const body: unknown = await response.json();
      if (!registryResponseContract(body)) throw new Error('invalid_payload');
      setData(body);
      setError(null);
    } catch {
      setError(tr('تعذّر تحميل إعدادات السجل', 'Could not load registry settings'));
    }
  }, [groupId, tr]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const query = groupId ? `?group=${encodeURIComponent(groupId)}` : '';
        const response = await fetch(`/api/settings-registry${query}`);
        if (!response.ok) throw new Error('load_failed');
        const body: unknown = await response.json();
        if (!registryResponseContract(body)) throw new Error('invalid_payload');
        if (!cancelled) {
          setData(body);
          setError(null);
        }
      } catch {
        if (!cancelled) {
          setError(tr('تعذّر تحميل إعدادات السجل', 'Could not load registry settings'));
        }
      }
    })();
    return () => { cancelled = true; };
  }, [groupId, tr]);

  const applySetting = (updated: RegistrySettingSnapshotDto) => {
    setData((current) => current ? {
      ...current,
      settings: current.settings.map((item) =>
        item.definition.key === updated.definition.key ? updated : item),
    } : current);
  };

  const handleUpdate = async (key: string, value: SettingValue, locked?: boolean) => {
    setBusyKey(key);
    setError(null);
    try {
      const payload: { value: SettingValue; locked?: boolean } = { value };
      if (locked !== undefined) payload.locked = locked;
      const response = await fetch(`/api/settings-registry/${encodeURIComponent(key)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!response.ok) {
        const failure: unknown = await response.json().catch(() => null);
        const message = record(failure) && errorPayloadContract(failure) ? failure.error : undefined;
        throw new Error(message ?? 'update_failed');
      }
      const body: unknown = await response.json();
      if (!singleSettingContract(body)) throw new Error('invalid_payload');
      applySetting(body.setting);
    } catch (err) {
      setError(err instanceof Error && err.message !== 'update_failed'
        ? err.message
        : tr('تعذّر تحديث الإعداد', 'Could not update setting'));
    } finally {
      setBusyKey(null);
    }
  };

  const handleReset = async (key: string) => {
    setBusyKey(key);
    setError(null);
    try {
      const response = await fetch(`/api/settings-registry/${encodeURIComponent(key)}`, {
        method: 'DELETE',
      });
      if (!response.ok) throw new Error('reset_failed');
      const body: unknown = await response.json();
      if (!singleSettingContract(body)) throw new Error('invalid_payload');
      applySetting(body.setting);
    } catch {
      setError(tr('تعذّر استعادة القيمة الافتراضية', 'Could not reset setting'));
    } finally {
      setBusyKey(null);
    }
  };

  if (!data && !error) {
    return <p className="wa-ps-field-meta">{tr('جارٍ تحميل الإعدادات...', 'Loading settings...')}</p>;
  }

  return (
    <>
      {error && (
        <div className="wa-ps-error" role="alert">
          <span>{error}</span>
          {!data && (
            <button type="button" className="wa-ps-button wa-ps-button-quiet" onClick={() => void load()}>
              {tr('إعادة المحاولة', 'Retry')}
            </button>
          )}
        </div>
      )}
      {data?.groups.map((group) => {
        const items = data.settings.filter((item) => item.definition.group === group.id);
        if (items.length === 0) return null;
        return (
          <RegistrySettingsGroupView
            key={group.id}
            group={group}
            settings={items}
            busyKey={busyKey}
            onUpdate={(key, value, locked) => void handleUpdate(key, value, locked)}
            onReset={(key) => void handleReset(key)}
          />
        );
      })}
    </>
  );
}
