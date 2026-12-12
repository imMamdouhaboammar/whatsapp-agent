import { defaultArabicNormalizer } from '../../../domain/arabic-normalizer';
import type { EmployeeReplyIntent } from './reply-classifier';

/**
 * #306: what happens to an employee's reply on a follow-up.
 * ignore: logged only. digest: waits for the next digest. notify: one short summary to the CEO now.
 * decide: a summary plus the decision the CEO is asked to make.
 */
export type ReplyRouting = 'ignore' | 'digest' | 'notify' | 'decide';

/**
 * Who hears about employee replies right away. important (default): notify and decide.
 * all: every reply, word for word, as before #306. digest_only: nothing right away.
 */
export const NOTIFY_POLICIES = ['important', 'all', 'digest_only'] as const;
export type NotifyPolicy = (typeof NOTIFY_POLICIES)[number];
export const DEFAULT_NOTIFY_POLICY: NotifyPolicy = 'important';

export function isNotifyPolicy(value: unknown): value is NotifyPolicy {
  return NOTIFY_POLICIES.some((policy) => policy === value);
}

export type ReplyRoutingReason =
  | 'acknowledgement'
  | 'completion_claim'
  | 'absence'
  | 'blocker'
  | 'waiting_on_peer'
  | 'new_time'
  | 'progress_update';

const tokens = (text: string) => defaultArabicNormalizer.tokenizeForSearch(text);

// Stored normalized, the same way a reply is read, so spelling variants (أ/ا, ة/ه) match.
const ACK_WORDS = new Set([
  'ok', 'okay', 'okk', 'kk', 'sure', 'thanks', 'thank', 'thx', 'ty', 'noted', 'np', 'alright', 'cool',
  'تمام', 'ماشي', 'حاضر', 'اوك', 'اوكي', 'طيب', 'شكرا', 'مشكور', 'مشكوره', 'تسلم', 'تسلمي', 'تسلمين',
  'ايوه', 'اه', 'ابشر', 'زين', 'اكيد', 'متشكر', 'متشكره', 'الف', 'مرسي',
].flatMap(tokens));
const ACK_PHRASES = ['on it', 'will do', 'got it', 'ان شاء الله', 'يعطيك العافية', 'تسلم ايدك'].map(tokens);
const FILLERS = new Set([
  'you', 'so', 'much', 'very', 'sir', 'boss', 'يا', 'فندم', 'باشا', 'حبيبي', 'استاذ', 'بيه', 'سيدي', 'جزيلا', 'كتير',
].flatMap(tokens));
const MAX_ACK_TOKENS = 6;
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;

function phraseAt(words: string[], index: number): number {
  for (const phrase of ACK_PHRASES) {
    if (phrase.every((word, offset) => words[index + offset] === word)) return phrase.length;
  }
  return 0;
}

/** True for "ok", "تمام", "👍", "on it" and the like: a reply that only acknowledges. */
export function isAcknowledgementOnly(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (!LETTER_OR_DIGIT.test(trimmed)) return true;
  const words = tokens(trimmed);
  if (words.length === 0 || words.length > MAX_ACK_TOKENS) return false;
  let acknowledged = false;
  for (let index = 0; index < words.length;) {
    const word = words[index] ?? '';
    const phrase = phraseAt(words, index);
    if (phrase > 0 || ACK_WORDS.has(word)) {
      acknowledged = true;
      index += Math.max(phrase, 1);
    } else if (FILLERS.has(word)) {
      index += 1;
    } else {
      return false;
    }
  }
  return acknowledged;
}

const ROUTE_BY_INTENT: Record<EmployeeReplyIntent, { routing: ReplyRouting; reason: ReplyRoutingReason }> = {
  done: { routing: 'notify', reason: 'completion_claim' },
  sick_leave: { routing: 'notify', reason: 'absence' },
  blocked: { routing: 'decide', reason: 'blocker' },
  waiting_on_peer: { routing: 'notify', reason: 'waiting_on_peer' },
  eta_committed: { routing: 'digest', reason: 'new_time' },
  general_update: { routing: 'digest', reason: 'progress_update' },
};

/** One routing outcome per classified reply; a classifier failure reads as a progress update. */
export function routeEmployeeReply(intent: EmployeeReplyIntent): { routing: ReplyRouting; reason: ReplyRoutingReason } {
  return ROUTE_BY_INTENT[intent];
}

/** Whether the CEO hears about this reply right away under the owner's policy. */
export function messagesCeoNow(policy: NotifyPolicy, routing: ReplyRouting): boolean {
  if (policy === 'all') return true;
  if (policy === 'digest_only') return false;
  return routing === 'notify' || routing === 'decide';
}
