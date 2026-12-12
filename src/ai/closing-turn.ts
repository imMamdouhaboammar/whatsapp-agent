import { DEFAULT_ALLOWED_REACTIONS, selectReaction } from '../domain/reaction-guard';
import type { AcknowledgementPreference, AcknowledgementTrace, ClosingKind } from '../domain/types';
import { isIdentityQuestion } from './disclosure-policy';

export type { ClosingKind } from '../domain/types';

/**
 * #333: a message that only thanks, agrees, pauses the thread ("ثواني وهرد عليك") or sends a
 * friendly emoji. A person reacts or writes two words and stops; the agent can do the same
 * without a model call.
 *
 * The detector is narrow on purpose, because a false closing is worse than an unneeded reply:
 * every word of the message has to be a closing word, so anything that also asks or tells
 * something goes to the model. A question mark, any digit (order numbers, dates, prices), a
 * sincere identity question, or an earlier agent message that asked something all rule it out.
 */

type WordRole = 'thanks' | 'ok' | 'hold' | 'filler';

const WORDS: ReadonlyArray<[WordRole, readonly string[]]> = [
  ['thanks', [
    'شكرا', 'متشكر', 'متشكره', 'متشكرين', 'ميرسي', 'مرسي', 'تسلم', 'تسلمي', 'تسلمين', 'تسلملي', 'يسلمو', 'يسلموا',
    'مشكور', 'مشكوره', 'مشكورين', 'يعطيك', 'جزاك', 'جزاكم', 'يخليك', 'يخليكي', 'يكرمك', 'شاكر', 'ممنون', 'ممنونك',
    'thanks', 'thank', 'thx', 'ty', 'tnx', 'appreciated', 'appreciate',
  ]],
  ['ok', [
    'تمام', 'ماشي', 'اوكي', 'اوك', 'اوكيه', 'حاضر', 'اتفقنا', 'طيب', 'زين', 'تم', 'جميل', 'حلو', 'عظيم', 'ممتاز', 'اكيد',
    'براحتك', 'ok', 'okay', 'okey', 'alright', 'great', 'perfect', 'cool', 'noted', 'got', 'sure',
  ]],
  ['hold', [
    'ثواني', 'ثانيه', 'لحظه', 'لحظات', 'دقيقه', 'دقايق', 'دقائق', 'شويه', 'بعدين',
    'هرد', 'ارد', 'وهرد', 'هرجع', 'ارجع', 'هرجعلك', 'ارجعلك', 'وارجعلك', 'وهرجعلك', 'هشوف', 'اشوف', 'وهشوف',
    'هكلمك', 'اكلمك', 'وهكلمك', 'later', 'minute', 'sec', 'second', 'moment', 'back', 'brb',
  ]],
  ['filler', [
    'يا', 'فندم', 'افندم', 'باشا', 'حبيبي', 'حبيبتي', 'غالي', 'غاليه', 'جدا', 'خالص', 'كتير', 'اوي', 'قوي', 'جزيلا',
    'ايدك', 'ربنا', 'الله', 'العافيه', 'خير', 'و', 'عليك', 'عليكي', 'عليكم',
    'you', 'so', 'much', 'very', 'a', 'to', 'will', 'get', 'me', 'give', 'just', 'it', 'i', 'll', 'lot', 'for', 'all',
  ]],
];

const ROLE_OF = new Map<string, WordRole>(WORDS.flatMap(([role, words]) => words.map((word) => [word, role] as const)));

/** Emoji a customer sends to close a thread warmly; any other emoji (😡, 💔) leaves it to the model. */
const FRIENDLY_EMOJI = new Set(['👍', '👌', '🙏', '❤', '♥', '😊', '🙂', '☺', '✅', '🌹', '💐', '🤝', '😍', '🥰', '💯', '👏']);

const MAX_WORDS = 8;
const EMOJI = /\p{Extended_Pictographic}/gu;
const EMOJI_JOINERS = /\u200D|\uFE0E|\uFE0F|\p{Emoji_Modifier}/gu;
const QUESTION = /[?؟]/;
const DIGIT = /[0-9٠-٩۰-۹]/;

function normalizeWords(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/(.)\1{2,}/gu, '$1')
    .replace(/[\p{P}\p{S}]/gu, ' ');
}

/** The kind of closing message, or null when the turn needs the model. */
export function detectClosingTurn(text: string, lastAgentMessage: string | undefined): ClosingKind | null {
  if (!lastAgentMessage?.trim() || QUESTION.test(lastAgentMessage)) return null;
  if (!text.trim() || QUESTION.test(text) || DIGIT.test(text) || isIdentityQuestion(text)) return null;

  const emoji = text.replace(EMOJI_JOINERS, '').match(EMOJI) ?? [];
  if (emoji.some((symbol) => !FRIENDLY_EMOJI.has(symbol))) return null;

  const words = normalizeWords(text.replace(EMOJI_JOINERS, '').replace(EMOJI, ' ')).split(/\s+/).filter(Boolean);
  if (words.length === 0) return emoji.length > 0 ? 'emoji_only' : null;
  if (words.length > MAX_WORDS) return null;

  const roles = new Set<WordRole>();
  for (const word of words) {
    const role = ROLE_OF.get(word);
    if (!role) return null;
    roles.add(role);
  }
  if (roles.has('hold')) return 'hold';
  if (roles.has('thanks')) return 'thanks';
  if (roles.has('ok')) return 'ok';
  return null;
}

type Dialect = 'egyptian' | 'gulf' | 'msa' | 'english';

/** At most four words and never a question, so the reply cannot restart the thread. */
const SHORT_TEXT: Record<Dialect, Record<ClosingKind, string>> = {
  egyptian: { thanks: 'العفو يا فندم', ok: 'تمام', hold: 'براحتك خالص', emoji_only: 'تحت أمرك' },
  gulf: { thanks: 'العفو', ok: 'تمام', hold: 'خذ راحتك', emoji_only: 'حاضرين' },
  msa: { thanks: 'عفوًا', ok: 'حسنًا', hold: 'خذ وقتك', emoji_only: 'في الخدمة' },
  english: { thanks: "You're welcome", ok: 'Great', hold: 'No rush', emoji_only: 'Anytime' },
};

const GULF_LANGUAGES = new Set(['ar-sa', 'ar-ae', 'ar-kw', 'ar-qa', 'ar-bh', 'ar-om']);

function dialectOf(language: string): Dialect {
  const normalized = language.trim().toLowerCase();
  if (normalized === 'ar-eg') return 'egyptian';
  if (GULF_LANGUAGES.has(normalized)) return 'gulf';
  return normalized === 'ar' || normalized.startsWith('ar-') ? 'msa' : 'english';
}

const REACTION: Record<Exclude<ClosingKind, 'emoji_only'>, string> = { thanks: '🙏', ok: '👍', hold: '👍' };

/** An emoji-only message gets its own emoji back when the agent may send it, otherwise 👍. */
function reactionFor(kind: ClosingKind, inboundText: string): string {
  if (kind !== 'emoji_only') return REACTION[kind];
  const sent = inboundText.replace(/[\uFE0E\uFE0F]/g, '');
  return DEFAULT_ALLOWED_REACTIONS.find((allowed) => sent.includes(allowed.replace(/[\uFE0E\uFE0F]/g, ''))) ?? '👍';
}

export interface AcknowledgementPlan extends AcknowledgementTrace {
  reaction?: string;
  text?: string;
}

/**
 * The answer to a closing turn under the owner's preference. A reaction the reaction guard would
 * not send, or reactions turned off, falls back to the short text.
 */
export function planAcknowledgement(input: {
  kind: ClosingKind;
  inboundText: string;
  preference: Exclude<AcknowledgementPreference, 'off'>;
  reactionsEnabled: boolean;
  language: string;
}): AcknowledgementPlan {
  if (input.preference === 'reaction_preferred') {
    const verdict = selectReaction({
      proposal: { emoji: reactionFor(input.kind, input.inboundText), fit: 'clear', reason: 'closing turn' },
      inboundText: input.inboundText,
      enabled: input.reactionsEnabled,
    });
    if ('emoji' in verdict) return { kind: input.kind, mode: 'reaction', reaction: verdict.emoji };
  }
  return { kind: input.kind, mode: 'short_text', text: SHORT_TEXT[dialectOf(input.language)][input.kind] };
}
