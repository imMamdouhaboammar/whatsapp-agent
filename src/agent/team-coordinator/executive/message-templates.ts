/**
 * #268 (WA-AUDIT-27): Executive Assistant messages per locale, with owner overrides.
 *
 * Nudges and the escalation notice are customer-facing (they reach employees and the
 * CEO), so the owner can rewrite them. The digest labels follow the locale only.
 */

export const EXECUTIVE_LOCALES = ['ar-EG', 'ar-SA', 'ar', 'en'] as const;
export type ExecutiveLocale = (typeof EXECUTIVE_LOCALES)[number];
/** The locale the Executive Assistant shipped with; existing workspaces keep it. */
export const DEFAULT_EXECUTIVE_LOCALE: ExecutiveLocale = 'ar-EG';

/** Templates an owner may override, with the variables each one may use. */
export const OVERRIDABLE_TEMPLATE_VARIABLES = {
  nudge1: ['name', 'task'],
  nudge2: ['name', 'task'],
  nudge3: ['name', 'task'],
  escalation: ['label', 'count', 'task']
} as const;
export type OverridableTemplateKey = keyof typeof OVERRIDABLE_TEMPLATE_VARIABLES;
export type ExecutiveTemplateOverrides = Partial<Record<OverridableTemplateKey, string>>;
export const MAX_TEMPLATE_LENGTH = 500;

interface ExecutiveCatalog {
  fallbackName: string;
  nudge1: string;
  nudge2: string;
  nudge3: string;
  escalation: string;
  digestTitle: string;
  digestDone: string;
  digestBlocked: string;
  digestWaiting: string;
  digestNone: string;
  conflict: string;
}

const CATALOG: Record<ExecutiveLocale, ExecutiveCatalog> = {
  'ar-EG': {
    fallbackName: 'يا بطل',
    nudge1: 'أهلاً {name}، طمني وصلت لإيه في "{task}"؟',
    nudge2: 'مساء الخير {name}، محتاجين تحديث سريع على "{task}" عشان ميعاد التسليم. فيه حاجة معطلاك؟',
    nudge3: 'تنبيه أخير {name}: لو مفيش تحديث على "{task}" خلال الساعة الجاية، هضطر أرفع الحالة للـ CEO عشان نرتب بديل.',
    escalation: '🚨 تصعيد متابعة: {label} ماردش بعد {count} محاولات بخصوص "{task}".',
    digestTitle: '📊 ملخص المتابعة اليومي ({time}):',
    digestDone: '✅ تم إنجازه ({count}):',
    digestBlocked: '⚠️ متأخر / محتاج قرارك ({count}):',
    digestWaiting: '⏳ في الانتظار ({count}):',
    digestNone: '• لا يوجد',
    conflict: 'تعارض'
  },
  'ar-SA': {
    fallbackName: 'يا الغالي',
    nudge1: 'هلا {name}، وش آخر الأخبار في "{task}"؟',
    nudge2: 'مساء الخير {name}، نحتاج تحديث سريع على "{task}" عشان موعد التسليم. فيه شي معطلك؟',
    nudge3: 'تنبيه أخير {name}: إذا ما وصلنا تحديث على "{task}" خلال الساعة الجاية، بنرفع الموضوع للمدير التنفيذي عشان نرتب البديل.',
    escalation: '🚨 تصعيد متابعة: {label} ما رد بعد {count} محاولات بخصوص "{task}".',
    digestTitle: '📊 ملخص المتابعة اليومي ({time}):',
    digestDone: '✅ تم إنجازه ({count}):',
    digestBlocked: '⚠️ متأخر أو يحتاج قرارك ({count}):',
    digestWaiting: '⏳ بالانتظار ({count}):',
    digestNone: '• لا يوجد',
    conflict: 'تعارض'
  },
  ar: {
    fallbackName: 'زميلنا',
    nudge1: 'مرحبًا {name}، ما آخر المستجدات في "{task}"؟',
    nudge2: 'مساء الخير {name}، نحتاج إلى تحديث سريع بشأن "{task}" قبل موعد التسليم. هل هناك ما يعيقك؟',
    nudge3: 'تنبيه أخير {name}: إذا لم يصلنا تحديث بشأن "{task}" خلال الساعة القادمة، سنرفع الأمر إلى المدير التنفيذي لترتيب بديل.',
    escalation: '🚨 تصعيد متابعة: لم يرد {label} بعد {count} محاولات بشأن "{task}".',
    digestTitle: '📊 ملخص المتابعة اليومي ({time}):',
    digestDone: '✅ تم إنجازه ({count}):',
    digestBlocked: '⚠️ متأخر أو بانتظار قرارك ({count}):',
    digestWaiting: '⏳ قيد الانتظار ({count}):',
    digestNone: '• لا يوجد',
    conflict: 'تعارض'
  },
  en: {
    fallbackName: 'team',
    nudge1: 'Hi {name}, how is "{task}" going?',
    nudge2: 'Hi {name}, could you send a quick update on "{task}" before the deadline? Is anything blocking you?',
    nudge3: 'Final reminder, {name}: if there is no update on "{task}" within the next hour, I will raise it with the CEO so we can arrange cover.',
    escalation: '🚨 Follow-up escalation: {label} has not replied after {count} reminders about "{task}".',
    digestTitle: '📊 Daily follow-up summary ({time}):',
    digestDone: '✅ Done ({count}):',
    digestBlocked: '⚠️ Late or needs your decision ({count}):',
    digestWaiting: '⏳ Waiting ({count}):',
    digestNone: '• None',
    conflict: 'Conflict'
  }
};

export function isExecutiveLocale(value: unknown): value is ExecutiveLocale {
  return typeof value === 'string' && EXECUTIVE_LOCALES.some((locale) => locale === value);
}

function isOverridableKey(value: string): value is OverridableTemplateKey {
  return Object.hasOwn(OVERRIDABLE_TEMPLATE_VARIABLES, value);
}

const PLACEHOLDER = /\{([^{}]*)\}/g;

/** Replaces {variable} placeholders. Values are inserted once, so a value holding braces stays literal. */
export function renderTemplate(template: string, values: Record<string, string | number>): string {
  return template.replace(PLACEHOLDER, (match, name: string) => {
    const value = values[name];
    return value === undefined ? match : String(value);
  });
}

/**
 * Validates owner overrides. Returns the cleaned overrides, or the first problem.
 * An empty or blank value removes the override, so the locale default applies.
 */
export function validateTemplateOverrides(input: unknown):
  { ok: true; overrides: ExecutiveTemplateOverrides } | { ok: false; error: string } {
  if (input === null || input === undefined) return { ok: true, overrides: {} };
  if (typeof input !== 'object' || Array.isArray(input)) return { ok: false, error: 'messageTemplates must be an object' };
  const overrides: ExecutiveTemplateOverrides = {};
  for (const [key, raw] of Object.entries(input)) {
    if (!isOverridableKey(key)) return { ok: false, error: `Unknown message template "${key}"` };
    if (raw === null) continue;
    if (typeof raw !== 'string') return { ok: false, error: `Message template "${key}" must be text` };
    const text = raw.trim();
    if (!text) continue;
    if (text.length > MAX_TEMPLATE_LENGTH) {
      return { ok: false, error: `Message template "${key}" is longer than ${MAX_TEMPLATE_LENGTH} characters` };
    }
    const allowed: readonly string[] = OVERRIDABLE_TEMPLATE_VARIABLES[key];
    for (const match of text.matchAll(PLACEHOLDER)) {
      const name = match[1] ?? '';
      if (!allowed.includes(name)) {
        return { ok: false, error: `Message template "${key}" uses {${name}}; allowed: ${allowed.map((v) => `{${v}}`).join(', ')}` };
      }
    }
    overrides[key] = text;
  }
  return { ok: true, overrides };
}

export interface ExecutiveMessages {
  nudge(input: { nudgeNumber: number; employeeName: string | null; task: string }): string;
  escalation(input: { label: string; count: number; task: string }): string;
  digest(input: { time: string; done: string[]; blocked: string[]; waiting: string[] }): string;
  conflictLabel: string;
}

export function executiveMessages(locale: ExecutiveLocale, overrides: ExecutiveTemplateOverrides = {}): ExecutiveMessages {
  const catalog = CATALOG[locale];
  const template = (key: OverridableTemplateKey): string => overrides[key] ?? catalog[key];
  const section = (title: string, lines: string[]): string[] => [
    renderTemplate(title, { count: lines.length }),
    lines.length ? lines.slice(0, 5).join('\n') : catalog.digestNone
  ];
  return {
    nudge({ nudgeNumber, employeeName, task }) {
      const key: OverridableTemplateKey = nudgeNumber <= 1 ? 'nudge1' : nudgeNumber === 2 ? 'nudge2' : 'nudge3';
      return renderTemplate(template(key), { name: employeeName || catalog.fallbackName, task });
    },
    escalation({ label, count, task }) {
      return renderTemplate(template('escalation'), { label, count, task });
    },
    digest({ time, done, blocked, waiting }) {
      return [
        renderTemplate(catalog.digestTitle, { time }),
        '',
        ...section(catalog.digestDone, done),
        '',
        ...section(catalog.digestBlocked, blocked),
        '',
        ...section(catalog.digestWaiting, waiting)
      ].join('\n');
    },
    conflictLabel: catalog.conflict
  };
}
