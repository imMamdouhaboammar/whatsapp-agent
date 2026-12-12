/**
 * Dialect-Aware Arabic Normalization & Tokenization Pipeline
 *
 * Inspired by Dhakira (https://github.com/h9-tec/Dhakira).
 * Zero-dependency TypeScript implementation for 0ms read/write normalization,
 * ~15-18% Arabic token compression, and dialect-aware search canonicalization.
 */

export type ArabicDialect =
  | 'MSA'
  | 'Gulf'
  | 'Egyptian'
  | 'Levantine'
  | 'Maghrebi'
  | 'English'
  | 'Mixed'
  | 'Unknown';

export interface DialectDetectionResult {
  dialect: ArabicDialect;
  confidence: number;
}

export interface ArabicNormalizerConfig {
  preserveAlifVariants?: boolean;
  normalizeTaaMarbuta?: boolean;
  normalizeYaa?: boolean;
  normalizeNumerals?: boolean;
  normalizePunctuation?: boolean;
  removeTatweel?: boolean;
  removeDiacritics?: boolean;
}

const ARABIC_DIACRITICS_RE = /[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06DC\u06DF-\u06E4\u06E7\u06E8\u06EA-\u06ED]/g;
const TATWEEL_RE = /\u0640/g;
const ALIF_VARIANTS_RE = /[\u0622\u0623\u0625\u0671]/g;
const ARABIC_CHAR_RE = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;
const LATIN_CHAR_RE = /[A-Za-z]/;
const TOKEN_PATTERN = /[\w\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]+/g;

const NUMERAL_MAP: Record<string, string> = {
  '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4',
  '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9',
  '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4',
  '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9',
};

const PUNCTUATION_MAP: Record<string, string> = {
  '\u060C': ',',
  '\u061B': ';',
  '\u061F': '?',
  '\u066A': '%',
  '\u066B': '.',
  '\u066C': ',',
};

const DIALECT_MARKERS: ReadonlyArray<{ dialect: Exclude<ArabicDialect, 'MSA' | 'English' | 'Mixed' | 'Unknown'>; markers: ReadonlyArray<string> }> = [
  {
    dialect: 'Egyptian',
    markers: ['ازيك', 'إزيك', 'عامل ايه', 'عايز', 'عاوز', 'كده', 'عشان', 'علشان', 'دلوقتي', 'بتاع', 'مفيش', 'مش', 'فاكر', 'ايه', 'إيه', 'فين', 'ليه', 'ازاي', 'بجد', 'حاضر', 'يعم'],
  },
  {
    dialect: 'Gulf',
    markers: ['شلونك', 'شخبارك', 'وش', 'ايش', 'الحين', 'واجد', 'مرة', 'زود', 'يبي', 'ابي', 'ابغى', 'عيل', 'ترا', 'زين', 'ماشي', 'خوش', 'ياخوي', 'الله يعطيك'],
  },
  {
    dialect: 'Levantine',
    markers: ['كيفك', 'شو', 'هيك', 'هلق', 'بدي', 'كتير', 'منيح', 'ليش', 'وين', 'عم', 'مشان', 'يعني', 'يلا', 'خلص', 'مافي', 'لك'],
  },
  {
    dialect: 'Maghrebi',
    markers: ['لاباس', 'كيداير', 'شنو', 'علاش', 'بزاف', 'مزيان', 'دابا', 'واش', 'بغيت', 'فيناهو', 'شحال', 'ديال', 'كاين', 'ماكانش'],
  },
];

export function hasArabic(text: string): boolean {
  return ARABIC_CHAR_RE.test(text);
}

export function removeDiacritics(text: string): string {
  return text.replace(ARABIC_DIACRITICS_RE, '');
}

export function removeTatweel(text: string): string {
  return text.replace(TATWEEL_RE, '');
}

export function normalizeAlif(text: string, preserveVariants = false): string {
  return preserveVariants ? text : text.replace(ALIF_VARIANTS_RE, '\u0627');
}

export function normalizeTaaMarbuta(text: string): string {
  return text.replace(/\u0629/g, '\u0647');
}

export function normalizeYaa(text: string): string {
  return text.replace(/\u0649/g, '\u064A');
}

export function normalizeNumerals(text: string): string {
  return text.replace(/[٠-٩۰-۹]/g, (ch) => NUMERAL_MAP[ch] ?? ch);
}

export function normalizePunctuation(text: string): string {
  return text.replace(/[\u060C\u061B\u061F\u066A\u066B\u066C]/g, (ch) => PUNCTUATION_MAP[ch] ?? ch);
}

export function normalizeWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

export class ArabicNormalizer {
  private readonly config: Required<ArabicNormalizerConfig>;

  constructor(config: ArabicNormalizerConfig = {}) {
    this.config = {
      preserveAlifVariants: config.preserveAlifVariants ?? false,
      normalizeTaaMarbuta: config.normalizeTaaMarbuta ?? true,
      normalizeYaa: config.normalizeYaa ?? true,
      normalizeNumerals: config.normalizeNumerals ?? true,
      normalizePunctuation: config.normalizePunctuation ?? true,
      removeTatweel: config.removeTatweel ?? true,
      removeDiacritics: config.removeDiacritics ?? true,
    };
  }

  /**
   * Dialect-aware normalization pipeline.
   */
  normalize(text: string, dialect?: ArabicDialect): string {
    if (!text) return text;

    let out = text.normalize('NFKC');
    out = normalizeAlif(out, this.config.preserveAlifVariants);

    // Skip taa marbuta normalization for Egyptian where distinction often matters
    if (this.config.normalizeTaaMarbuta && dialect !== 'Egyptian') {
      out = normalizeTaaMarbuta(out);
    }

    // Skip yaa normalization for Maghrebi where alif maksura is common
    if (this.config.normalizeYaa && dialect !== 'Maghrebi') {
      out = normalizeYaa(out);
    }

    if (this.config.normalizeNumerals) out = normalizeNumerals(out);
    if (this.config.normalizePunctuation) out = normalizePunctuation(out);
    if (this.config.removeTatweel) out = removeTatweel(out);
    if (this.config.removeDiacritics) out = removeDiacritics(out);

    return normalizeWhitespace(out);
  }

  /**
   * Aggressive canonicalization for BM25, deduplication, and entity matching.
   */
  normalizeForSearch(text: string): string {
    return this.normalizeSearchText(text, true);
  }

  private normalizeSearchText(text: string, foldYaa: boolean): string {
    if (!text) return text;
    let out = text.normalize('NFKC');
    out = normalizeAlif(out, false);
    out = normalizeTaaMarbuta(out);
    if (foldYaa) out = normalizeYaa(out);
    out = normalizeNumerals(out);
    out = normalizePunctuation(out);
    out = removeTatweel(out);
    out = removeDiacritics(out);
    return normalizeWhitespace(out).toLowerCase();
  }

  /**
   * Light normalization for stored text (preserves readability while compressing noise).
   */
  normalizeForStorage(text: string): string {
    if (!text) return text;
    let out = text.normalize('NFKC');
    out = removeTatweel(out);
    out = normalizeNumerals(out);
    out = out.replace(/\u066A/g, '%');
    return normalizeWhitespace(out);
  }

  /**
   * Zero-dependency heuristic dialect classifier for Arabic & bilingual WhatsApp text.
   */
  detectDialect(text: string): DialectDetectionResult {
    const clean = normalizeWhitespace(text);
    if (!clean) return { dialect: 'Unknown', confidence: 0 };

    const isAr = hasArabic(clean);
    const isLat = LATIN_CHAR_RE.test(clean);
    if (!isAr && isLat) return { dialect: 'English', confidence: 0.95 };
    if (!isAr) return { dialect: 'Unknown', confidence: 0 };

    const normalized = this.normalizeForSearch(clean);
    const tokens = new Set(this.tokenizeForSearch(clean));

    let bestDialect: ArabicDialect = 'MSA';
    let bestHits = 0;

    for (const group of DIALECT_MARKERS) {
      let hits = 0;
      for (const marker of group.markers) {
        const normMarker = this.normalizeForSearch(marker);
        if (normMarker.includes(' ')) {
          if (normalized.includes(normMarker)) hits += 2;
        } else if (tokens.has(normMarker)) {
          hits += 1;
        }
      }
      if (hits > bestHits) {
        bestHits = hits;
        bestDialect = group.dialect;
      }
    }

    if (bestHits > 0) {
      const confidence = Math.min(0.95, 0.55 + bestHits * 0.15);
      return { dialect: bestDialect, confidence };
    }

    if (isLat) {
      return { dialect: 'Mixed', confidence: 0.7 };
    }

    return { dialect: 'MSA', confidence: 0.65 };
  }

  /**
   * Tokenize bilingual Arabic + Latin text for BM25 and lexical similarity.
   */
  tokenizeForSearch(text: string): string[] {
    const normalized = this.normalizeForSearch(text);
    if (!normalized) return [];
    const matches = normalized.match(TOKEN_PATTERN);
    if (!matches) return [];
    return matches.filter((token) => token.length > 1 || /^\d$/.test(token));
  }

  /** Preserve standalone على for lexical stopword filtering, not entity matching. */
  tokenizeForLexicalSearch(text: string): string[] {
    const tokens = this.normalizeSearchText(text, false).match(TOKEN_PATTERN) ?? [];
    return tokens
      .filter((token) => token.length > 1 || /^\d$/.test(token))
      .map((token) => token === 'على' ? token : normalizeYaa(token));
  }

}

export const defaultArabicNormalizer = new ArabicNormalizer();

const SEARCH_STOPWORDS: ReadonlySet<string> = new Set([
  // Normalized Arabic stopwords; علي is also a personal name and is not a stopword
  'في', 'من', 'على', 'الى', 'الي', 'عن', 'مع', 'هذا', 'هذه',
  'التي', 'الذي', 'ان', 'او', 'ما', 'هو', 'هي', 'كان', 'كل', 'قد',
  // English stopwords
  'the', 'is', 'are', 'was', 'were', 'in', 'on', 'at', 'to', 'for',
  'of', 'and', 'or', 'it', 'this', 'that', 'with', 'as', 'by', 'from',
  'be', 'has', 'have', 'had', 'do', 'does', 'did',
]);

const ARABIC_PREFIXES = ['وال', 'بال', 'كال', 'فال', 'ال'] as const;
const ARABIC_SUFFIXES = ['ون', 'ين', 'ات', 'ها', 'هم', 'هن', 'كم', 'يه', 'ه'] as const;
const ENGLISH_SUFFIXES = ['ation', 'ing', 'ied', 'ies', 'ed', 'er', 'or', 'es', 'ly', 's'] as const;
const ASCII_LOWER_RE = /^[a-z]+$/;
const ASCII_SKELETON_INPUT_RE = /^[a-z]{4,}$/;
const ASCII_VOWELS: ReadonlySet<string> = new Set(['a', 'e', 'i', 'o', 'u', 'y']);
const MAX_BIGRAMS_PER_DOC = 128;

const RECENCY_TOKENS: ReadonlySet<string> = new Set([
  // MSA + Egyptian/Gulf/Levantine Arabic recency cues (normalized)
  'حاليا', 'الان', 'دلوقتي', 'الحين', 'هلق', 'اخر', 'الجديد', 'مؤخرا', 'الاخير', 'احدث',
  // English recency cues
  'current', 'currently', 'now', 'latest', 'recent', 'recently', 'updated', 'last', 'new', 'newest',
]);

export function isSearchStopword(token: string): boolean {
  return SEARCH_STOPWORDS.has(token.toLowerCase());
}

export function stemBilingualToken(token: string): string {
  if (!token) return token;

  if (hasArabic(token)) {
    let stem = token;
    for (const prefix of ARABIC_PREFIXES) {
      if (stem.startsWith(prefix) && stem.length - prefix.length >= 3) {
        stem = stem.slice(prefix.length);
        break;
      }
    }
    for (const suffix of ARABIC_SUFFIXES) {
      if (stem.endsWith(suffix) && stem.length - suffix.length >= 3) {
        stem = stem.slice(0, stem.length - suffix.length);
        break;
      }
    }
    return stem;
  }

  if (ASCII_LOWER_RE.test(token)) {
    for (const suffix of ENGLISH_SUFFIXES) {
      if (token.endsWith(suffix) && token.length - suffix.length >= 3) {
        return token.slice(0, token.length - suffix.length);
      }
    }
  }

  return token;
}

export function consonantSkeleton(stem: string): string | null {
  if (!ASCII_SKELETON_INPUT_RE.test(stem)) return null;

  let skeleton = stem.charAt(0);
  for (let i = 1; i < stem.length; i++) {
    const ch = stem.charAt(i);
    if (!ASCII_VOWELS.has(ch) && ch !== skeleton[skeleton.length - 1]) {
      skeleton += ch;
    }
  }

  return skeleton.length >= 3 ? skeleton : null;
}

export function extractTokenBigrams(tokens: ReadonlyArray<string>): string[] {
  const filtered: string[] = [];
  for (const token of tokens) {
    if (!isSearchStopword(token)) {
      filtered.push(token);
    }
  }

  const bigrams: string[] = [];
  const limit = Math.min(filtered.length - 1, MAX_BIGRAMS_PER_DOC);
  for (let i = 0; i < limit; i++) {
    bigrams.push(`${filtered[i]}_${filtered[i + 1]}`);
  }
  return bigrams;
}

export function hasRecencyIntent(query: string): boolean {
  const tokens = defaultArabicNormalizer.tokenizeForSearch(query);
  for (const token of tokens) {
    if (RECENCY_TOKENS.has(token)) {
      return true;
    }
  }
  return false;
}
