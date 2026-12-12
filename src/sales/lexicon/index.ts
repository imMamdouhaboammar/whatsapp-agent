import { defaultArabicNormalizer } from '../../domain/arabic-normalizer';
import { EGYPTIAN_PACK } from './eg';
import { ENGLISH_PACK } from './en';
import { GULF_PACK } from './gulf';
import { MSA_PACK } from './msa';
import { INTENT_THRESHOLDS } from './thresholds';
import {
  INTENT_CUES,
  type DialectPack,
  type IntentCue,
  type IntentEvidence,
  type IntentLabel,
  type IntentThresholds,
  type LexiconDialect
} from './types';

export { INTENT_CUES } from './types';
export type { DialectPack, IntentCue, IntentEvidence, IntentLabel, IntentThresholds, LexiconDialect } from './types';
export { INTENT_THRESHOLDS } from './thresholds';

export const DIALECT_PACKS: readonly DialectPack[] = [EGYPTIAN_PACK, GULF_PACK, MSA_PACK, ENGLISH_PACK];

interface CueWeight {
  readonly label: IntentEvidence['label'];
  readonly weight: number;
  readonly sign: 1 | -1;
}

/**
 * What one cue adds to, or takes from, each label. A cue can support one
 * label and count against the other: an exit lowers buy as well as raising
 * churn, and an order lowers churn.
 */
const CUE_WEIGHTS: Readonly<Record<IntentCue, readonly CueWeight[]>> = {
  purchase_intent: [{ label: 'buy', weight: 0.48, sign: 1 }, { label: 'churn', weight: 0.2, sign: -1 }],
  price_inquiry: [{ label: 'buy', weight: 0.25, sign: 1 }],
  urgency: [{ label: 'buy', weight: 0.18, sign: 1 }],
  evaluation: [{ label: 'buy', weight: 0.12, sign: 1 }],
  assurance: [{ label: 'buy', weight: 0.12, sign: 1 }, { label: 'churn', weight: 0.1, sign: -1 }],
  soft_exit: [{ label: 'churn', weight: 0.4, sign: 1 }, { label: 'buy', weight: 0.25, sign: -1 }],
  deferral: [{ label: 'churn', weight: 0.3, sign: 1 }, { label: 'buy', weight: 0.15, sign: -1 }],
  price_objection: [{ label: 'churn', weight: 0.3, sign: 1 }, { label: 'buy', weight: 0.25, sign: -1 }],
  complaint: [{ label: 'churn', weight: 0.45, sign: 1 }],
  trust_concern: [{ label: 'churn', weight: 0.45, sign: 1 }, { label: 'buy', weight: 0.1, sign: -1 }],
  cancellation: [{ label: 'churn', weight: 0.55, sign: 1 }, { label: 'buy', weight: 0.35, sign: -1 }],
  competitor: [{ label: 'churn', weight: 0.3, sign: 1 }, { label: 'buy', weight: 0.15, sign: -1 }]
};

/** Cues that only count next to another buying cue in the same message ("today" alone is small talk). */
const AMPLIFIER_CUES: ReadonlySet<IntentCue> = new Set(['urgency']);
/** A negation before these turns the order into a withdrawal ("مش عايز اطلب"). */
const FLIP_ON_NEGATION: ReadonlySet<IntentCue> = new Set(['purchase_intent']);
/** A negation before these cancels them ("مش غالي", "not a scam", "I don't want to cancel"). */
const DROP_ON_NEGATION: ReadonlySet<IntentCue> = new Set([
  'evaluation', 'price_objection', 'complaint', 'trust_concern', 'competitor', 'deferral', 'cancellation'
]);
const CONCERN_CUES: ReadonlySet<IntentCue> = new Set(['complaint', 'trust_concern', 'cancellation']);

const NEGATORS: ReadonlySet<string> = new Set([
  'مش', 'مو', 'مب', 'ما', 'لا', 'لم', 'لن', 'ليس', 'مافي', 'مفيش', 'مافيش', 'مافيه',
  'not', 'dont', 'doesnt', 'didnt', 'wont', 'cant', 'never', 'no'
]);
/**
 * Negations that can also reach past one more word before an order ("مش
 * هقدر اطلب"). The rest ("لا", "no") only negate what follows them, so "لا
 * خلاص عايز اطلب" stays an order.
 */
const WIDE_NEGATORS: ReadonlySet<string> = new Set(['مش', 'مو', 'مب', 'ما', 'لم', 'لن', 'ليس']);
/**
 * Words a negation reaches through: wanting, articles and intensifiers ("مش
 * عايز الغي", "don't want to cancel", "not a scam", "not too expensive").
 */
const PASS_THROUGH: ReadonlySet<string> = new Set([
  'عايز', 'عاوز', 'عايزه', 'عاوزه', 'حابب', 'ناوي', 'ابي', 'ابغى', 'ابغي', 'اريد', 'اود',
  'want', 'wanna', 'to', 'need', 'a', 'an', 'the', 'too', 'so', 'very', 'really', 'that', 'be', 'going'
]);
/** Set phrases that only say "no problem"; they are cut out before matching. */
const NO_PROBLEM_PHRASES: readonly string[] = [
  'مفيش مشكله', 'مافيش مشكله', 'ما فيه مشكله', 'مافيه مشكله', 'ما في مشكله', 'مافي مشكله', 'لا مشكله',
  'لا توجد مشكله', 'لا يوجد مشكله', 'مش مشكله', 'مو مشكله', 'no problem', 'no problems', 'not a problem',
  'no worries', 'no prob'
];
/** Clause punctuation is kept as this token so a negation never reaches across it. */
const BOUNDARY = ',';
const QUESTION_OPENERS: ReadonlySet<string> = new Set([
  'هل', 'فيه', 'عليه', 'عندكم', 'ممكن', 'ينفع', 'يمديني', 'يصير', 'does', 'do', 'is', 'are', 'can', 'any'
]);

/**
 * The scorer's normal form: alef, yaa and taa marbuta folded, diacritics and
 * tatweel removed, Arabic question mark mapped to "?", apostrophes dropped
 * ("don't" -> "dont"), stretched letters cut to one ("تمااام" -> "تمام").
 */
export function normalizeIntentText(text: string): string {
  return defaultArabicNormalizer
    // A line break ends a clause; the search normalizer would fold it into a space.
    .normalizeForSearch(text.replace(/[\r\n]+/g, ` ${BOUNDARY} `))
    .replace(/['’]/g, '')
    .replace(/(\p{L})\1{2,}/gu, '$1')
    .replace(/[.,!;:]+/g, ` ${BOUNDARY} `)
    .replace(/[^\p{L}\p{N}?,]+/gu, ' ')
    .replace(/\?/g, ' ? ')
    .replace(/\s+/g, ' ')
    .trim();
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const ARABIC_LETTER = /\p{Script=Arabic}/u;

/**
 * Arabic words carry attached particles, so each Arabic token may take the
 * article (سعر also matches السعر), and the
 * first one may also take "and/so" plus "with/for" (والسعر, بالسعر, للطلب).
 * A phrase that starts with a negation takes only "and/so": "لما" is "when".
 */
function tokenPattern(token: string, position: number, negationFirst: boolean): string {
  const exact = token.startsWith('=');
  const bare = exact ? token.slice(1) : token;
  const open = bare.endsWith('*');
  const stem = normalizeIntentText(open ? bare.slice(0, -1) : bare);
  const body = open ? `${escapeRegExp(stem)}[^\\s?,]*` : escapeRegExp(stem);
  if (exact || !ARABIC_LETTER.test(stem)) return body;
  const article = stem.startsWith('ال') ? '' : '(?:ال)?';
  if (position > 0) return `${article}${body}`;
  if (negationFirst) return `[وف]?${body}`;
  // A short stem with a bare "with/for" glued on is usually another word (ارد -> بارد).
  if (stem.length <= 3) return `[وف]?(?:بال|لل|ال)?${body}`;
  return `[وف]?(?:بال|لل|ب|ل)?${article}${body}`;
}

function phrasePattern(phrase: string): string {
  const tokens = phrase.split(/\s+/).filter(Boolean);
  const negationFirst = NEGATORS.has(normalizeIntentText(tokens[0] ?? ''));
  return tokens.map((token, position) => tokenPattern(token, position, negationFirst)).join(' ');
}

interface CompiledCue {
  readonly dialect: LexiconDialect;
  readonly cue: IntentCue;
  readonly pattern: RegExp;
}

function compilePacks(packs: readonly DialectPack[]): CompiledCue[] {
  const compiled: CompiledCue[] = [];
  for (const pack of packs) {
    for (const cue of INTENT_CUES) {
      const phrases = pack.phrases[cue] ?? [];
      if (phrases.length === 0) continue;
      const alternatives = [...new Set(phrases.map(phrasePattern))]
        .toSorted((a, b) => b.length - a.length)
        .join('|');
      compiled.push({ dialect: pack.dialect, cue, pattern: new RegExp(`(?<=^| )(?:${alternatives})(?= |$)`, 'gu') });
    }
  }
  return compiled;
}

const COMPILED = compilePacks(DIALECT_PACKS);
const NO_PROBLEM = new RegExp(
  `(?<=^| )(?:${NO_PROBLEM_PHRASES.map((phrase) => escapeRegExp(normalizeIntentText(phrase))).join('|')})(?= |$)`,
  'gu'
);

/** Words after which "ما" means "before/until/whenever", not "not" ("قبل ما اطلب"). */
const MA_CONJUNCTIONS: ReadonlySet<string> = new Set(['قبل', 'بعد', 'لحد', 'لغايه', 'زي', 'كل', 'اول']);

interface Token {
  readonly text: string;
  readonly start: number;
}

function isNegator(tokens: readonly Token[], position: number, question: boolean): boolean {
  const token = tokens[position]?.text ?? '';
  if (!NEGATORS.has(token)) return false;
  if (token !== 'ما') return true;
  // "ما" opening a question asks "what" ("ما رقم الحساب؟"), as does "ما" before a
  // noun with the article ("ما الفرق", "ما السعر"); a negated verb takes no article.
  if (position === 0 && question) return false;
  if ((tokens[position + 1]?.text ?? '').startsWith('ال')) return false;
  return !MA_CONJUNCTIONS.has(tokens[position - 1]?.text ?? '');
}

/**
 * The negation that governs the match at `index`, if any: the word right
 * before it once wanting, articles and intensifiers are passed, or, for an
 * order, a wide negation one word further back. Never across a clause.
 */
function negationBefore(normalized: string, index: number, reachFurther: boolean): Token | undefined {
  const tokens: Token[] = [...normalized.slice(0, index).matchAll(/\S+/g)].map((match) => ({ text: match[0], start: match.index }));
  const clauseStart = tokens.findLastIndex((token) => token.text === BOUNDARY || token.text === '?') + 1;
  const clause = tokens.slice(clauseStart);
  const question = isQuestion(normalized);
  let position = clause.length - 1;
  while (position >= 0 && PASS_THROUGH.has(clause[position]?.text ?? '')) position -= 1;
  if (position < 0) return undefined;
  if (isNegator(clause, position, question)) return clause[position];
  const further = position - 1;
  if (reachFurther && further >= 0 && WIDE_NEGATORS.has(clause[further]?.text ?? '') && isNegator(clause, further, question)) {
    return clause[further];
  }
  return undefined;
}

function startsWithNegator(phrase: string): boolean {
  const first = phrase.split(' ')[0] ?? '';
  return NEGATORS.has(first) || NEGATORS.has(first.replace(/^[وف]/u, ''));
}

function isQuestion(normalized: string): boolean {
  if (normalized.includes('?')) return true;
  const first = normalized.split(' ')[0] ?? '';
  return QUESTION_OPENERS.has(first);
}

interface CueHit {
  readonly cue: IntentCue;
  readonly dialect: LexiconDialect;
  readonly phrase: string;
}

function evidenceFor(hit: CueHit): IntentEvidence[] {
  return CUE_WEIGHTS[hit.cue].map(({ label, weight, sign }) => ({ label, weight, sign, cue: hit.cue, dialect: hit.dialect, phrase: hit.phrase }));
}

/**
 * Signed evidence for one customer message. Each cue counts once per message,
 * through its longest matching phrase.
 */
interface RawMatch {
  readonly cue: IntentCue;
  readonly dialect: LexiconDialect;
  readonly phrase: string;
  readonly start: number;
  readonly ownNegation: boolean;
  readonly negation?: Token;
}

export function extractIntentEvidence(text: string): IntentEvidence[] {
  const normalized = normalizeIntentText(text).replace(NO_PROBLEM, BOUNDARY);
  if (!normalized) return [];

  const matches: RawMatch[] = [];
  for (const { dialect, cue, pattern } of COMPILED) {
    for (const match of normalized.matchAll(pattern)) {
      const ownNegation = startsWithNegator(match[0]);
      const negation = ownNegation ? undefined : negationBefore(normalized, match.index, FLIP_ON_NEGATION.has(cue));
      matches.push({ cue, dialect, phrase: match[0], start: match.index, ownNegation, negation });
    }
  }
  // "مش عايز الغي": the negation belongs to the cancel, so "مش عايز" is no withdrawal either.
  const spentNegations = new Set(
    matches.filter((match) => match.negation && DROP_ON_NEGATION.has(match.cue)).map((match) => match.negation?.start)
  );

  const hits = new Map<IntentCue, CueHit>();
  const record = (hit: CueHit): void => {
    const current = hits.get(hit.cue);
    // The longest phrase is the most specific one, and its pack names the dialect.
    if (!current || hit.phrase.length > current.phrase.length) hits.set(hit.cue, hit);
  };
  for (const match of matches) {
    if (match.cue === 'soft_exit' && match.ownNegation && spentNegations.has(match.start)) continue;
    if (match.negation && DROP_ON_NEGATION.has(match.cue)) continue;
    if (match.negation && FLIP_ON_NEGATION.has(match.cue)) {
      record({ cue: 'soft_exit', dialect: match.dialect, phrase: `${match.negation.text} ${match.phrase}` });
      continue;
    }
    record({ cue: match.cue, dialect: match.dialect, phrase: match.phrase });
  }

  // Warranty and returns: a question is evaluation; next to a complaint it is a concern.
  const assurance = hits.get('assurance');
  if (assurance) {
    const concerned = [...hits.keys()].some((cue) => CONCERN_CUES.has(cue));
    if (concerned || !isQuestion(normalized)) hits.delete('assurance');
  }

  const evidence = [...hits.values()].flatMap(evidenceFor);
  const hasBuyingCue = evidence.some((entry) => entry.label === 'buy' && entry.sign === 1 && !AMPLIFIER_CUES.has(entry.cue));
  return hasBuyingCue ? evidence : evidence.filter((entry) => !AMPLIFIER_CUES.has(entry.cue));
}

export interface IntentScore {
  readonly buy: number;
  readonly churn: number;
  readonly evidence: IntentEvidence[];
}

export function sumEvidence(evidence: readonly IntentEvidence[]): { buy: number; churn: number } {
  let buy = 0;
  let churn = 0;
  for (const entry of evidence) {
    const value = entry.sign * entry.weight;
    if (entry.label === 'buy') buy += value;
    else churn += value;
  }
  return { buy: Math.round(buy * 1000) / 1000, churn: Math.round(churn * 1000) / 1000 };
}

export function scoreIntent(text: string): IntentScore {
  const evidence = extractIntentEvidence(text);
  return { ...sumEvidence(evidence), evidence };
}

/**
 * Message-level label. The thresholds come from
 * `bun run eval:intent-lexicon --write` over tests/fixtures/intent-dialect.
 */
export function classifyIntent(score: { buy: number; churn: number }, thresholds: IntentThresholds = INTENT_THRESHOLDS): IntentLabel {
  if (score.churn >= thresholds.churn && score.churn > score.buy) return 'churn';
  if (score.buy >= thresholds.buy) return 'buy';
  return 'neutral';
}
