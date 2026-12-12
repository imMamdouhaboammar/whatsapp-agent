import { afterEach, describe, expect, it } from 'bun:test';
import type { GeminiClient } from '../src/ai/gemini-client';
import { ModeratorAgent } from '../src/ai/moderator-agent';
import { MemoryStore } from '../src/domain/memory-store';

// A saved policy whose default action is "reply" must not undo a draft the moderator's own
// guardrails chose for an intent no rule covers.
const CHAT = '201000000377@s.whatsapp.net';
const REPLY_BY_DEFAULT = { version: 1, defaultAction: 'reply' as const, minConfidence: 0.5, rules: [] };

const memories: MemoryStore[] = [];
afterEach(() => {
  for (const memory of memories.splice(0)) memory.close();
});

async function runTurn(replyText: string) {
  const memory = new MemoryStore({ dbPath: ':memory:' });
  memories.push(memory);
  const gemini: Pick<GeminiClient, 'generateContent'> = {
    generateContent: async () => ({
      text: JSON.stringify({ action: 'reply', intent: 'other', replyText, reasoning: 'answer', confidence: 0.95 }),
    }),
  };
  const moderator = new ModeratorAgent(gemini, memory, { policy: REPLY_BY_DEFAULT });
  const message = { id: `m-${crypto.randomUUID()}`, chatId: CHAT, sender: CHAT, text: 'مين معايا؟', timestamp: Date.now(), isFromMe: false, isGroup: false, type: 'text' as const };
  memory.addMessage(message);
  memory.setChatMode(CHAT, 'autopilot');
  return moderator.processInboundMessage(message);
}

describe('a saved default of reply keeps guardrail drafts', () => {
  it('holds a reply that claims to be human', async () => {
    const result = await runTurn('أنا إنسان طبعاً، معاك سارة.');
    expect(result.decision.action).toBe('draft');
    expect(result.shouldSendImmediately).toBe(false);
  });

  it('holds a reply the date check blocked', async () => {
    const result = await runTurn('We are currently in 2019, so the old price holds.');
    expect(result.decision.action).toBe('draft');
    expect(result.shouldSendImmediately).toBe(false);
  });

  it('still sends an ordinary reply under that default', async () => {
    const result = await runTurn('أهلاً، أقدر أساعدك في إيه؟');
    expect(result.decision.action).toBe('reply');
    expect(result.shouldSendImmediately).toBe(true);
  });
});
