/**
 * Layered typed runtime settings registry (#928).
 *
 * Adapted from matheusmongarde/zapflow (MIT license) at commit
 * 4a274683772546f47f3e7fb53f4102e0879cca70.
 *
 * Every runtime owner setting is declared once with its type, default, bounds,
 * group, and bilingual label so readers share one resolver and the cockpit
 * renders generically from metadata alone.
 *
 * Guardrail values (SendLedger rate/duplicate limits, fail-closed policies,
 * budget hard-stop / unpriced-model policy, claim gate, credential screening,
 * SSRF guards, and honest-disclosure rules) remain code constants and must
 * never be registered here.
 */
import {
  CALL_FALLBACK_COOLDOWN_MAX_MINUTES,
  CALL_FALLBACK_DEFAULT_COOLDOWN_MINUTES,
  REPLY_DELAY_MAX_SECONDS,
} from './assistant-settings';
import {
  VERIFICATION_DEFAULT_NEGATIVE_TTL_DAYS,
  VERIFICATION_DEFAULT_POSITIVE_TTL_DAYS,
  VERIFICATION_MAX_NEGATIVE_TTL_DAYS,
  VERIFICATION_MAX_POSITIVE_TTL_DAYS,
} from './whatsapp-verification';

export const SETTINGS_LAYERS = ['default', 'business'] as const;
export type SettingLayer = (typeof SETTINGS_LAYERS)[number];

export type SettingValueType = 'boolean' | 'integer' | 'number' | 'string' | 'enum';
export type SettingValue = boolean | number | string;

export interface SettingLabel {
  readonly en: string;
  readonly ar: string;
}

export interface SettingOption {
  readonly value: string;
  readonly label: SettingLabel;
}

export interface SettingGroupDefinition {
  readonly id: SettingGroup;
  readonly label: SettingLabel;
  readonly description: SettingLabel;
}

export type SettingGroup = 'assistant' | 'budgets' | 'agenda' | 'executive';

export interface SettingDefinition {
  readonly key: string;
  readonly group: SettingGroup;
  readonly type: SettingValueType;
  readonly defaultValue: SettingValue;
  readonly label: SettingLabel;
  readonly description: SettingLabel;
  readonly min?: number;
  readonly max?: number;
  readonly maxLength?: number;
  readonly options?: readonly SettingOption[];
}

export interface SettingLayerEntry {
  readonly key: string;
  readonly layer: SettingLayer;
  readonly value: SettingValue;
  readonly locked: boolean;
  readonly updatedAt?: number;
  readonly updatedBy?: string | null;
}

export interface ResolvedSetting {
  readonly key: string;
  readonly value: SettingValue;
  readonly source: SettingLayer;
  readonly locked: boolean;
}

export interface ResolvedSettingSnapshot {
  readonly definition: SettingDefinition;
  readonly resolved: ResolvedSetting;
}

export class UnknownSettingError extends Error {
  readonly code = 'setting_unknown';
  constructor(readonly key: string) {
    super(`Unknown runtime setting: ${key}`);
    this.name = 'UnknownSettingError';
  }
}

export class SettingValidationError extends Error {
  constructor(
    readonly key: string,
    readonly code: 'setting_invalid_type' | 'setting_out_of_bounds' | 'setting_invalid_option',
    message: string,
  ) {
    super(message);
    this.name = 'SettingValidationError';
  }
}

export class SettingLockedError extends Error {
  readonly code = 'setting_locked';
  constructor(
    readonly key: string,
    readonly lockedByLayer: SettingLayer,
    message?: string,
  ) {
    super(message ?? `Setting ${key} is locked by layer ${lockedByLayer}`);
    this.name = 'SettingLockedError';
  }
}

export function isSettingLayer(value: unknown): value is SettingLayer {
  return value === 'default' || value === 'business';
}

export const SETTINGS_GROUPS: readonly SettingGroupDefinition[] = [
  {
    id: 'assistant',
    label: { en: 'Assistant behavior', ar: 'سلوك المساعد' },
    description: {
      en: 'Runtime timing, presence, and verification defaults.',
      ar: 'القيم الافتراضية للتوقيت والظهور والتحقق من الأرقام.',
    },
  },
  {
    id: 'budgets',
    label: { en: 'Budget alerts', ar: 'تنبيهات الميزانية' },
    description: {
      en: 'Alert thresholds and default window for new spend policies.',
      ar: 'عتبات التنبيه والفترة الافتراضية لسياسات الإنفاق الجديدة.',
    },
  },
  {
    id: 'agenda',
    label: { en: 'Scheduling defaults', ar: 'إعدادات الجدولة' },
    description: {
      en: 'Default slot lengths and booking reminder timing.',
      ar: 'المدة الافتراضية للمواعيد وتوقيت التذكيرات.',
    },
  },
  {
    id: 'executive',
    label: { en: 'Executive cadence', ar: 'إيقاع المساعد التنفيذي' },
    description: {
      en: 'Digest timezone and initial follow-up cadence.',
      ar: 'المنطقة الزمنية للملخص وموعد التذكير الأول.',
    },
  },
];

export const SETTINGS_REGISTRY: readonly SettingDefinition[] = [
  {
    key: 'assistant.replyDelayMinSeconds',
    group: 'assistant',
    type: 'integer',
    defaultValue: 0,
    min: 0,
    max: REPLY_DELAY_MAX_SECONDS,
    label: { en: 'Minimum reply delay (s)', ar: 'الحد الأدنى للانتظار قبل الرد (ث)' },
    description: {
      en: 'Lower bound of the wait before sending an automated reply.',
      ar: 'الحد الأدنى لمدة الانتظار قبل إرسال الرد التلقائي.',
    },
  },
  {
    key: 'assistant.replyDelayMaxSeconds',
    group: 'assistant',
    type: 'integer',
    defaultValue: 0,
    min: 0,
    max: REPLY_DELAY_MAX_SECONDS,
    label: { en: 'Maximum reply delay (s)', ar: 'الحد الأقصى للانتظار قبل الرد (ث)' },
    description: {
      en: 'Upper bound of the wait before sending an automated reply.',
      ar: 'الحد الأقصى لمدة الانتظار قبل إرسال الرد التلقائي.',
    },
  },
  {
    key: 'assistant.callFallbackCooldownMinutes',
    group: 'assistant',
    type: 'integer',
    defaultValue: CALL_FALLBACK_DEFAULT_COOLDOWN_MINUTES,
    min: 0,
    max: CALL_FALLBACK_COOLDOWN_MAX_MINUTES,
    label: { en: 'Call fallback cooldown (min)', ar: 'الفاصل بين ردود المكالمات (د)' },
    description: {
      en: 'Minimum minutes between fallback texts for repeated calls.',
      ar: 'أقل مدة بالدقائق بين ردود المكالمات لنفس المتصل.',
    },
  },
  {
    key: 'assistant.verificationPositiveTtlDays',
    group: 'assistant',
    type: 'integer',
    defaultValue: VERIFICATION_DEFAULT_POSITIVE_TTL_DAYS,
    min: 1,
    max: VERIFICATION_MAX_POSITIVE_TTL_DAYS,
    label: { en: 'Verified number cache (days)', ar: 'صلاحية التحقق الإيجابي (أيام)' },
    description: {
      en: 'Days to reuse a positive on-WhatsApp verdict.',
      ar: 'عدد الأيام لإعادة استخدام نتيجة وجود الرقم على واتساب.',
    },
  },
  {
    key: 'assistant.verificationNegativeTtlDays',
    group: 'assistant',
    type: 'integer',
    defaultValue: VERIFICATION_DEFAULT_NEGATIVE_TTL_DAYS,
    min: 1,
    max: VERIFICATION_MAX_NEGATIVE_TTL_DAYS,
    label: { en: 'Unregistered number cache (days)', ar: 'صلاحية التحقق السلبي (أيام)' },
    description: {
      en: 'Days to reuse a negative on-WhatsApp verdict.',
      ar: 'عدد الأيام لإعادة استخدام نتيجة عدم وجود الرقم على واتساب.',
    },
  },
  {
    key: 'assistant.presenceMode',
    group: 'assistant',
    type: 'enum',
    defaultValue: 'always_online',
    options: [
      { value: 'always_online', label: { en: 'Always online', ar: 'أونلاين دائمًا' } },
      { value: 'online_when_replying', label: { en: 'Online when replying', ar: 'أونلاين وقت الرد فقط' } },
    ],
    label: { en: 'Presence mode', ar: 'وضع الظهور' },
    description: {
      en: 'Whether the connected number stays online or appears only while replying.',
      ar: 'تحديد ما إذا كان الرقم يظهر متصلًا دائمًا أم أثناء الرد فقط.',
    },
  },
  {
    key: 'assistant.simulateTypingDelay',
    group: 'assistant',
    type: 'boolean',
    defaultValue: true,
    label: { en: 'Simulate typing indicator', ar: 'محاكاة مؤشر الكتابة' },
    description: {
      en: 'Display a typing indicator briefly before sending replies.',
      ar: 'إظهار مؤشر «يكتب...» لفترة وجيزة قبل إرسال الرد.',
    },
  },
  {
    key: 'budgets.defaultWarnPercent',
    group: 'budgets',
    type: 'integer',
    defaultValue: 80,
    min: 1,
    max: 100,
    label: { en: 'Default warning threshold (%)', ar: 'نسبة التنبيه الافتراضية (%)' },
    description: {
      en: 'Percentage of a spend budget that opens a warning incident.',
      ar: 'نسبة استهلاك الميزانية التي تطلق تنبيهًا.',
    },
  },
  {
    key: 'budgets.defaultWindowKind',
    group: 'budgets',
    type: 'enum',
    defaultValue: 'daily',
    options: [
      { value: 'daily', label: { en: 'Daily', ar: 'يومي' } },
      { value: 'monthly', label: { en: 'Monthly', ar: 'شهري' } },
    ],
    label: { en: 'Default budget window', ar: 'فترة الميزانية الافتراضية' },
    description: {
      en: 'Default reset window applied to newly created budget policies.',
      ar: 'فترة تجدد الميزانية المطبقة على السياسات الجديدة.',
    },
  },
  {
    key: 'agenda.defaultSlotDurationMinutes',
    group: 'agenda',
    type: 'integer',
    defaultValue: 30,
    min: 5,
    max: 480,
    label: { en: 'Default slot duration (min)', ar: 'مدة الموعد الافتراضية (د)' },
    description: {
      en: 'Default booking length when a service does not specify one.',
      ar: 'المدة الافتراضية للحجز عند عدم تحديد مدة خاصة للخدمة.',
    },
  },
  {
    key: 'agenda.reminderLeadMinutes',
    group: 'agenda',
    type: 'integer',
    defaultValue: 60,
    min: 5,
    max: 1440,
    label: { en: 'Reminder lead time (min)', ar: 'توقيت التذكير قبل الموعد (د)' },
    description: {
      en: 'Minutes before a scheduled reservation to send the reminder.',
      ar: 'عدد الدقائق قبل الموعد لإرسال رسالة التذكير.',
    },
  },
  {
    key: 'executive.digestTimezone',
    group: 'executive',
    type: 'string',
    defaultValue: 'Africa/Cairo',
    maxLength: 64,
    label: { en: 'Digest timezone', ar: 'المنطقة الزمنية للملخص' },
    description: {
      en: 'IANA timezone used when resolving daily digest hours.',
      ar: 'اسم المنطقة الزمنية (IANA) المستخدمة في حساب مواعيد الملخص.',
    },
  },
  {
    key: 'executive.firstNudgeIntervalMinutes',
    group: 'executive',
    type: 'integer',
    defaultValue: 180,
    min: 5,
    max: 10080,
    label: { en: 'First nudge delay (min)', ar: 'مهلة التذكير الأول (د)' },
    description: {
      en: 'Minutes before the first executive follow-up nudge is due.',
      ar: 'عدد الدقائق قبل استحقاق أول تذكير للمتابعة.',
    },
  },
];

const REGISTRY_BY_KEY = new Map<string, SettingDefinition>(
  SETTINGS_REGISTRY.map((definition) => [definition.key, definition]),
);

const GROUP_IDS = new Set<string>(SETTINGS_GROUPS.map((group) => group.id));

export function isSettingGroup(value: string): value is SettingGroup {
  return GROUP_IDS.has(value);
}

export function getSettingDefinition(key: string): SettingDefinition {
  const definition = REGISTRY_BY_KEY.get(key);
  if (!definition) throw new UnknownSettingError(key);
  return definition;
}

export function listSettingDefinitions(group?: SettingGroup): readonly SettingDefinition[] {
  if (!group) return SETTINGS_REGISTRY;
  return SETTINGS_REGISTRY.filter((definition) => definition.group === group);
}

function validateNumeric(definition: SettingDefinition, value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new SettingValidationError(definition.key, 'setting_invalid_type', `${definition.key} must be a finite number`);
  }
  if (definition.type === 'integer' && !Number.isInteger(value)) {
    throw new SettingValidationError(definition.key, 'setting_invalid_type', `${definition.key} must be an integer`);
  }
  if (definition.min !== undefined && value < definition.min) {
    throw new SettingValidationError(definition.key, 'setting_out_of_bounds', `${definition.key} must be >= ${definition.min}`);
  }
  if (definition.max !== undefined && value > definition.max) {
    throw new SettingValidationError(definition.key, 'setting_out_of_bounds', `${definition.key} must be <= ${definition.max}`);
  }
  return value;
}

export function validateSettingValue(definition: SettingDefinition, value: unknown): SettingValue {
  switch (definition.type) {
    case 'boolean':
      if (typeof value !== 'boolean') {
        throw new SettingValidationError(definition.key, 'setting_invalid_type', `${definition.key} must be a boolean`);
      }
      return value;
    case 'integer':
    case 'number':
      return validateNumeric(definition, value);
    case 'string': {
      if (typeof value !== 'string' || value.trim().length === 0) {
        throw new SettingValidationError(definition.key, 'setting_invalid_type', `${definition.key} must be a non-empty string`);
      }
      const maxLength = definition.maxLength ?? 512;
      if (value.length > maxLength) {
        throw new SettingValidationError(definition.key, 'setting_out_of_bounds', `${definition.key} must be at most ${maxLength} characters`);
      }
      return value;
    }
    case 'enum': {
      if (typeof value !== 'string' || !definition.options?.some((option) => option.value === value)) {
        throw new SettingValidationError(definition.key, 'setting_invalid_option', `${definition.key} has an unsupported option`);
      }
      return value;
    }
    default: {
      throw new SettingValidationError(definition.key, 'setting_invalid_type', `${definition.key} has an unsupported type`);
    }
  }
}

/**
 * Single canonical resolver for a runtime setting across layers (`default` -> `business`).
 * Validates bounds on every present layer entry and prevents subsequent layers from
 * overriding a value locked by an earlier layer.
 */
export function resolveSetting(
  keyOrDefinition: string | SettingDefinition,
  entries: readonly SettingLayerEntry[],
): ResolvedSetting {
  const definition = typeof keyOrDefinition === 'string'
    ? getSettingDefinition(keyOrDefinition)
    : keyOrDefinition;

  const byLayer = new Map<SettingLayer, SettingLayerEntry>();
  for (const entry of entries) {
    if (entry.key !== definition.key) continue;
    byLayer.set(entry.layer, entry);
  }

  let resolved: ResolvedSetting = {
    key: definition.key,
    value: validateSettingValue(definition, definition.defaultValue),
    source: 'default',
    locked: false,
  };

  for (const layer of SETTINGS_LAYERS) {
    const entry = byLayer.get(layer);
    if (!entry) continue;
    const validated = validateSettingValue(definition, entry.value);
    if (resolved.locked) continue;
    resolved = {
      key: definition.key,
      value: validated,
      source: layer,
      locked: entry.locked,
    };
  }

  return resolved;
}

/**
 * Enforces lock rules before writing or clearing a setting entry at `targetLayer`.
 * A value locked by another layer cannot be overridden; updating a layer that is
 * already locked requires passing `locked: false` explicitly.
 */
export function assertSettingWritable(
  key: string,
  existingEntries: readonly SettingLayerEntry[],
  targetLayer: SettingLayer,
  requestedLocked: boolean | undefined,
): void {
  for (const entry of existingEntries) {
    if (entry.key !== key || !entry.locked) continue;
    if (entry.layer !== targetLayer) {
      throw new SettingLockedError(key, entry.layer);
    }
    if (requestedLocked !== false) {
      throw new SettingLockedError(key, entry.layer, `Setting ${key} is locked; unlock it explicitly before modifying`);
    }
  }
}
