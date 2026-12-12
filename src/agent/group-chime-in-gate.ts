/**
 * #292: in a group, a cheap rule decides whether the assistant may speak before any model runs.
 * Waiting is the default: only `consider` creates a reply job, and the model can still ignore it.
 */
import { defaultArabicNormalizer } from '../domain/arabic-normalizer';
import type { ChatMessage, ChatSummary, GroupPolicy } from '../domain/types';

export type { GroupPolicy } from '../domain/types';

/** A member's message this soon after someone else's question is taken as the answer. */
export const ANSWER_WINDOW_MS = 2 * 60_000;
/** After the connected number speaks in a group, it waits this long unless addressed. */
export const GROUP_COOLDOWN_MS = 10 * 60_000;

export type ChimeInDecision =
  | { action: 'consider'; reason: 'policy_all' | 'mentioned' | 'quoted_assistant' | 'named' | 'open_question' }
  | { action: 'wait'; reason: 'policy_off' | 'not_addressed' | 'cooldown' | 'answered_by_member' };

/** A group stored before the rule existed keeps replying as before; a new one replies only when addressed. */
export function effectiveGroupPolicy(chat: Pick<ChatSummary, 'groupPolicy'> | undefined): GroupPolicy {
  if (!chat) return 'mentions_only';
  return chat.groupPolicy ?? 'all';
}

const QUESTION = /[?؟]\s*$/u;

function isQuestion(text: string): boolean {
  return QUESTION.test(text.trim());
}

const words = (text: string) => defaultArabicNormalizer.tokenizeForSearch(text);

/** True when the persona's name appears as whole words, in order, so "Nour Shop" matches but "Nourhan" does not. */
function namesAssistant(text: string, name: string): boolean {
  const wanted = words(name);
  if (wanted.length === 0) return false;
  const said = words(text);
  return said.some((_, start) => wanted.every((word, offset) => said[start + offset] === word));
}

/** Most groups the gate remembers at once; the oldest is forgotten first. */
const MAX_GROUPS = 1000;

interface GroupMemory {
  lastOwnMessageAt?: number;
  lastQuestion?: { sender: string; at: number };
}

export class GroupChimeInGate {
  private readonly groups = new Map<string, GroupMemory>();

  forget(chatId: string): void {
    this.groups.delete(chatId);
  }

  /** True once the gate holds this group's recent activity. */
  knows(chatId: string): boolean {
    return this.groups.has(chatId);
  }

  /** Records what the gate needs from every group message, its own included. */
  observe(message: ChatMessage): void {
    const memory = this.groups.get(message.chatId) ?? {};
    this.groups.delete(message.chatId);
    if (message.isFromMe) {
      memory.lastOwnMessageAt = Math.max(memory.lastOwnMessageAt ?? 0, message.timestamp);
    } else if (isQuestion(message.text)) {
      memory.lastQuestion = { sender: message.sender, at: message.timestamp };
    } else if (memory.lastQuestion && memory.lastQuestion.sender !== message.sender) {
      // Someone else answered it, so it no longer waits for an answer.
      memory.lastQuestion = undefined;
    }
    this.groups.set(message.chatId, memory);
    if (this.groups.size > MAX_GROUPS) {
      const oldest = this.groups.keys().next().value;
      if (oldest !== undefined) this.groups.delete(oldest);
    }
  }

  decide(message: ChatMessage, context: { policy: GroupPolicy; assistantName: string; now: number }): ChimeInDecision {
    if (context.policy === 'off') return { action: 'wait', reason: 'policy_off' };
    if (context.policy === 'all') return { action: 'consider', reason: 'policy_all' };
    if (message.mentionsMe) return { action: 'consider', reason: 'mentioned' };
    if (message.quotesMe) return { action: 'consider', reason: 'quoted_assistant' };
    if (namesAssistant(message.text, context.assistantName)) return { action: 'consider', reason: 'named' };
    if (context.policy === 'mentions_only') return { action: 'wait', reason: 'not_addressed' };

    const memory = this.groups.get(message.chatId);
    if (memory?.lastOwnMessageAt !== undefined && context.now - memory.lastOwnMessageAt < GROUP_COOLDOWN_MS) {
      return { action: 'wait', reason: 'cooldown' };
    }
    if (isQuestion(message.text)) return { action: 'consider', reason: 'open_question' };
    // A quote without a participant carries the group's own id, which is no member.
    const quoted = message.quotedMessage?.sender;
    const repliesToMember = quoted !== undefined && !quoted.endsWith('@g.us') && quoted !== message.sender;
    const question = memory?.lastQuestion;
    const answersRecentQuestion = question !== undefined && question.sender !== message.sender
      && context.now - question.at < ANSWER_WINDOW_MS;
    if (repliesToMember || answersRecentQuestion) return { action: 'wait', reason: 'answered_by_member' };
    return { action: 'wait', reason: 'not_addressed' };
  }
}
