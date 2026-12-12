/**
 * WA-AUDIT-09 (#252): dialect presets for the assistant persona. The dialect is chosen by the
 * business owner instead of being hard-coded to one market, and each preset adds its own
 * writing-style fragment to the system instruction.
 */
export interface DialectPreset {
  /** Value stored in `persona.language`. */
  language: string;
  label: { ar: string; en: string };
  tone: string;
  /** Style instruction appended to the system prompt for this dialect. */
  styleFragment: string;
}

export const DIALECT_PRESETS: readonly DialectPreset[] = [
  {
    language: 'ar-EG',
    label: { ar: 'عربي مصري', en: 'Egyptian Arabic' },
    tone: 'طبيعي وبشوش ومحترف باللهجة المصرية',
    styleFragment: 'اكتب باللهجة المصرية العامية الطبيعية كما يكتب الناس على واتساب: جمل قصيرة ومباشرة ودودة.',
  },
  {
    language: 'ar-SA',
    label: { ar: 'عربي خليجي / سعودي', en: 'Gulf / Saudi Arabic' },
    tone: 'ودود ومحترم ومحترف باللهجة الخليجية',
    styleFragment: 'اكتب باللهجة الخليجية السعودية البيضاء المفهومة في الخليج: جمل قصيرة ومهذبة ومباشرة.',
  },
  {
    language: 'ar',
    label: { ar: 'عربي فصيح', en: 'Modern Standard Arabic' },
    tone: 'مهني وواضح ومهذب بالعربية الفصحى المعاصرة',
    styleFragment: 'اكتب بالعربية الفصحى المعاصرة البسيطة: جمل قصيرة وواضحة بدون تكلف.',
  },
  {
    language: 'en',
    label: { ar: 'إنجليزي', en: 'English' },
    tone: 'Friendly, clear and professional',
    styleFragment: 'Write in plain, friendly English as people write on WhatsApp: short, direct sentences.',
  },
];

export const DEFAULT_DIALECT = 'ar';

export function dialectPreset(language: string): DialectPreset | undefined {
  const normalized = language.trim().toLowerCase();
  return DIALECT_PRESETS.find((preset) => preset.language.toLowerCase() === normalized);
}

/** The style line for the persona's language, or an empty string for a custom language. */
export function dialectStyleFragment(language: string): string {
  return dialectPreset(language)?.styleFragment ?? '';
}
