import { defaultArabicNormalizer } from '../domain/arabic-normalizer';

/**
 * What a customer's message does to the follow-ups already planned for them
 * (#291). Deterministic and model-free: it runs on every inbound message.
 *
 * Phrases are written in their natural spelling and normalized like the
 * message. A token ending in `*` also matches longer words that start with it.
 */

const DAY_MS = 86_400_000;
/** A requested delay never pushes a follow-up more than this far out. */
export const MAX_RESCHEDULE_DAYS = 30;
/** "Later" with no time ("كلمني بعدين") waits this long. */
export const VAGUE_LATER_DAYS = 3;

export type ReplyDisposition =
  | { kind: 'opt_out'; phrase: string }
  | { kind: 'withdraw'; reason: 'purchase_completed' | 'not_interested' | 'resolved'; phrase: string }
  | { kind: 'reschedule'; reason: 'customer_requested_later'; dueAt: number; phrase: string }
  | { kind: 'keep_cancelled'; reason: 'customer_replied' };

/** A whole message that is only one of these (plus politeness) is an opt-out: "stop", "STOP please". */
const OPT_OUT_WORDS = [
  'stop', 'stopall', 'unsubscribe', 'optout', 'opt out', 'cancel updates', 'berhenti', 'توقف', 'ايقاف', 'الغاء الاشتراك'
];
/**
 * The standard keywords that also mean other things in a shop chat ("Cancel
 * please" about an order): an opt-out only when they are the whole message.
 */
const STANDALONE_OPT_OUT_WORDS = ['cancel', 'end', 'quit', 'batal', 'keluar', 'الغاء', 'وقف', 'وقفوا'];
/** Words that may sit around a one-word opt-out without changing it. */
const POLITENESS = new Set([
  'please', 'pls', 'plz', 'now', 'thanks', 'thank', 'you', 'thx', 'ok', 'okay',
  'لو', 'سمحت', 'سمحتو', 'من', 'فضلك', 'فضلكم', 'شكرا', 'الحين', 'دلوقتي', 'حالا', 'يا', 'ريت', 'خلاص'
]);
/** Phrases that opt out wherever they stand in the message. */
const OPT_OUT_PHRASES = [
  'stop messaging', 'stop sending', 'stop texting', 'stop contacting', 'stop the messages', 'unsubscribe me',
  'opt me out', 'remove me from your list', 'remove me from the list', 'remove me from your contacts', 'remove my number',
  'dont message me', 'dont text me', 'dont contact me', 'do not message me', 'do not contact me', 'do not text me',
  'no more messages', 'take me off your list', 'take me off the list',
  'الغاء الاشتراك', 'وقف الرسايل', 'وقف الرسائل', 'اوقف الرسايل', 'اوقف الرسائل', 'وقفوا الرسايل', 'وقفوا الرسائل',
  'بطلوا تبعت*', 'بطلوا ترسل*', 'بطل تبعت*', 'متبعتليش', 'متبعتوليش', 'ما تبعتليش', 'ما تبعتوليش', 'متبعتوش',
  'لا ترسل لي', 'لا ترسلوا لي', 'لا ترسلون لي', 'لا ترسل رسائل', 'لا ترسل رسايل', 'لا ترسلوا رسائل', 'لا تراسلني', 'لا تراسلوني', 'ما ترسلون*', 'ما ابي رسايل', 'ما ابغى رسايل', 'ما ابي رسائل',
  'مش عايز رسايل', 'مش عاوز رسايل', 'لا اريد رسائل', 'لا اريد رسايل', 'شيلوا رقمي', 'شيل رقمي',
  'امسحوا رقمي', 'امسح رقمي', 'احذفوا رقمي', 'احذف رقمي'
];
const PURCHASE_COMPLETED = [
  'اشتريت*', 'شريت*', 'شريته*', 'اشتريناه*', 'تم الشراء', 'جبته من', 'جبتها من', 'خدته من', 'خدتها من',
  'already bought', 'i bought', 'bought it', 'bought one', 'already purchased', 'i purchased', 'got one elsewhere'
];
const NOT_INTERESTED = [
  'مش مهتم*', 'مو مهتم*', 'غير مهتم*', 'لست مهتم*', 'لا يهمني', 'مش محتاج*', 'ما احتاج*', 'مبقتش محتاج*',
  'ما عاد احتاج*', 'لا شكرا', 'not interested', 'no longer interested', 'no thanks', 'dont need it'
];
const RESOLVED = [
  'استلمت*', 'وصلني', 'وصلتني', 'وصلنا', 'اتحلت', 'اتحل', 'انحلت', 'تم الحل', 'received it', 'received the order',
  'it arrived', 'problem solved', 'all sorted'
];
/** Asking to be contacted. A time alone ("هبعتلك بكرة", the customer's own promise) is no ask. */
const CONTACT_ASK = [
  'كلمني', 'كلموني', 'تكلموني', 'تكلمني', 'ابعتلي', 'ابعتولي', 'راسلني', 'راسلوني', 'تواصل معي', 'تواصلوا معي',
  'ذكرني', 'فكرني', 'ارجعلي', 'ارجعولي', 'call me', 'text me', 'message me', 'contact me', 'remind me',
  'get back to me', 'reach out to me', 'ping me', 'follow up with me'
];
/** Fixed delays, in days. */
const LATER_TIMES: ReadonlyArray<{ phrases: readonly string[]; days: number }> = [
  { phrases: ['بعد بكره', 'بعد بكرا', 'day after tomorrow'], days: 2 },
  { phrases: ['بكره', 'بكرا', 'باكر', 'غدا', 'tomorrow'], days: 1 },
  { phrases: ['بعد يومين', 'in two days', 'in a couple of days', 'in a couple days'], days: 2 },
  { phrases: ['بعد اسبوعين', 'in two weeks', 'in a couple of weeks'], days: 14 },
  { phrases: ['الاسبوع الجاي', 'الاسبوع القادم', 'الاسبوع الياي', 'الاسبوع اللي جاي', 'بعد اسبوع', 'next week', 'in a week'], days: 7 },
  { phrases: ['الشهر الجاي', 'الشهر القادم', 'الشهر الياي', 'الشهر اللي جاي', 'بعد شهر', 'next month', 'in a month'], days: 30 }
];
const VAGUE_LATER = ['بعدين', 'لاحقا', 'وقت تاني', 'وقت ثاني', 'later', 'another time'];
const NEGATORS = new Set(['مش', 'مو', 'ما', 'لا', 'لم', 'لسه', 'not', 'dont', 'didnt', 'havent', 'hasnt', 'never', 'no']);
/** "لا" and "no" before a phrase are usually the word "no" ("لا، وقفوا الرسايل"), not its negation. */
const INTERJECTIONS = new Set(['لا', 'no']);
/** Clause punctuation stays as this token, so nothing reaches across it. */
const BOUNDARY = ',';
const ARABIC_NUMBERS: Readonly<Record<string, number>> = {
  واحد: 1, اتنين: 2, اثنين: 2, تلات: 3, تلاته: 3, ثلاث: 3, ثلاثه: 3, اربع: 4, اربعه: 4, خمس: 5, خمسه: 5,
  سته: 6, ست: 6, سبع: 7, سبعه: 7, عشر: 10, عشره: 10, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, ten: 10
};

function normalize(text: string): string {
  return defaultArabicNormalizer
    .normalizeForSearch(text)
    .replace(/['’]/g, '')
    .replace(/(\p{L})\1{2,}/gu, '$1')
    .replace(/[.,!?;:\n]+/g, ` ${BOUNDARY} `)
    .replace(/[^\p{L}\p{N},]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** One regex for a phrase list; an Arabic word may carry "and/so" in front (وبطلوا). */
function compile(phrases: readonly string[]): RegExp {
  const alternatives = phrases
    .map((phrase) =>
      phrase
        .split(' ')
        .map((token) => (token.endsWith('*') ? `${escapeRegExp(normalize(token.slice(0, -1)))}\\S*` : escapeRegExp(normalize(token))))
        .join(' ')
    )
    .toSorted((a, b) => b.length - a.length)
    .join('|');
  return new RegExp(`(?<=^| )[وف]?(?:${alternatives})(?= |$)`, 'gu');
}

const OPT_OUT_WORDS_SET = new Set(OPT_OUT_WORDS.map(normalize));
const STANDALONE_SET = new Set(STANDALONE_OPT_OUT_WORDS.map(normalize));
const OPT_OUT_RE = compile(OPT_OUT_PHRASES);
const PURCHASE_RE = compile(PURCHASE_COMPLETED);
const NOT_INTERESTED_RE = compile(NOT_INTERESTED);
const RESOLVED_RE = compile(RESOLVED);
const CONTACT_RE = compile(CONTACT_ASK);
const LATER_RES = LATER_TIMES.map(({ phrases, days }) => ({ pattern: compile(phrases), days }));
const VAGUE_RE = compile(VAGUE_LATER);
const IN_DAYS_RE = /(?<=^| )(?:بعد|in) ([^\s,]+) (?:يوم|ايام|days?)(?= |$)/u;

function startsWithNegator(phrase: string): boolean {
  return NEGATORS.has((phrase.split(' ')[0] ?? '').replace(/^[وف]/u, ''));
}

/** The first match not negated by the word right before it ("don't stop messaging"), within its clause. */
function firstMatch(normalized: string, pattern: RegExp): string | undefined {
  for (const match of normalized.matchAll(pattern)) {
    if (startsWithNegator(match[0])) return match[0];
    const previous = normalized.slice(0, match.index).trim().split(' ').at(-1) ?? '';
    if (NEGATORS.has(previous) && !INTERJECTIONS.has(previous)) continue;
    return match[0];
  }
  return undefined;
}

/**
 * "stop", "Stop please", "STOP STOP": an opt-out word with nothing but
 * politeness and repeats around it; "CANCEL" or "end" only on its own.
 */
function bareOptOut(normalized: string): string | undefined {
  const words = normalized.split(' ').filter((word) => word && word !== BOUNDARY);
  const whole = [...new Set(words)].join(' ');
  if (STANDALONE_SET.has(whole)) return whole;
  const polite = [...new Set(words.filter((word) => !POLITENESS.has(word)))].join(' ');
  return OPT_OUT_WORDS_SET.has(polite) ? polite : undefined;
}

/** The opt-out phrase in a message, or null. Shared with the compliance guard. */
export function detectOptOut(text: string): { phrase: string } | null {
  const normalized = normalize(text);
  if (!normalized) return null;
  const phrase = bareOptOut(normalized) ?? firstMatch(normalized, OPT_OUT_RE);
  return phrase ? { phrase } : null;
}

function requestedDays(normalized: string): { days: number; phrase: string } | undefined {
  if (!firstMatch(normalized, CONTACT_RE)) return undefined;
  const counted = IN_DAYS_RE.exec(normalized);
  if (counted?.[1]) {
    const raw = counted[1];
    const days = /^\d+$/u.test(raw) ? Number.parseInt(raw, 10) : ARABIC_NUMBERS[raw];
    if (days && days > 0) return { days, phrase: counted[0] };
  }
  for (const { pattern, days } of LATER_RES) {
    const phrase = firstMatch(normalized, pattern);
    if (phrase) return { days, phrase };
  }
  const vague = firstMatch(normalized, VAGUE_RE);
  return vague ? { days: VAGUE_LATER_DAYS, phrase: vague } : undefined;
}

/**
 * One disposition for every follow-up planned for the contact: opt out first,
 * then a finished purchase, lost interest or a resolved topic, then a request
 * to be contacted at a later time. Anything else keeps today's cancel.
 */
export function classifyReplyForPendingActions(text: string, now: number): ReplyDisposition {
  const optOut = detectOptOut(text);
  if (optOut) return { kind: 'opt_out', phrase: optOut.phrase };
  const normalized = normalize(text);
  const withdrawals = [
    ['purchase_completed', PURCHASE_RE],
    ['not_interested', NOT_INTERESTED_RE],
    ['resolved', RESOLVED_RE]
  ] as const;
  for (const [reason, pattern] of withdrawals) {
    const phrase = firstMatch(normalized, pattern);
    if (phrase) return { kind: 'withdraw', reason, phrase };
  }
  const later = requestedDays(normalized);
  if (later) {
    const days = Math.min(later.days, MAX_RESCHEDULE_DAYS);
    return { kind: 'reschedule', reason: 'customer_requested_later', dueAt: now + days * DAY_MS, phrase: later.phrase };
  }
  return { kind: 'keep_cancelled', reason: 'customer_replied' };
}
