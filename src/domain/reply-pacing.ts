import { MessageSplitter } from './message-splitter';
import type { ModeratorPersona } from './types';

export type TypingDelaySettings = Pick<ModeratorPersona, 'simulateTypingDelay' | 'minTypingDelayMs' | 'maxTypingDelayMs'>;

export interface PlannedBubble {
  text: string;
  /** How long the contact sees "typing…" before this bubble goes out. */
  simulatedDelayMs: number;
}

const CHARS_PER_SECOND = 28;
/**
 * The longest wait before one bubble. Three bubbles stay inside the 30-second leases that the
 * inbound job and each send hold, so a slow reply is never taken for a stalled one and sent twice.
 */
export const MAX_BUBBLE_WAIT_MS = 8_000;
const splitter = new MessageSplitter();

/** A share in [0, 1) fixed by the message and the bubble, so the decision and the delivery plan the same waits. */
function variation(key: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) hash = Math.imul(hash ^ key.charCodeAt(i), 0x01000193);
  return (hash >>> 0) / 0x1_0000_0000;
}

function typingDelay(text: string, index: number, messageId: string, settings: TypingDelaySettings): number {
  if (!settings.simulateTypingDelay) return 0;
  const share = variation(`${messageId}:${index}:${text}`);
  // The first bubble also covers reading the customer's message.
  const pause = index === 0 ? 700 + share * 800 : 400 + share * 500;
  const total = Math.round((text.trim().length / CHARS_PER_SECOND) * 1000 + pause);
  const ceiling = Math.min(settings.maxTypingDelayMs, MAX_BUBBLE_WAIT_MS);
  return Math.min(Math.max(total, Math.min(settings.minTypingDelayMs, ceiling)), ceiling);
}

/**
 * Splits the reply to one inbound message into the bubbles delivery sends, each with the wait the
 * owner's settings allow.
 */
export function planReplyBubbles(replyText: string, settings: TypingDelaySettings, messageId: string): PlannedBubble[] {
  return splitter.split(replyText).map((text, index) => ({ text, simulatedDelayMs: typingDelay(text, index, messageId, settings) }));
}
