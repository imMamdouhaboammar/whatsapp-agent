import { afterEach, describe, expect, it } from 'bun:test';
import { MemoryStore } from '../src/domain/memory-store';
import { DEFAULT_OUTBOUND_LIMITS, SendIntentService } from '../src/domain/send-intent-service';
import type { SendIntentInput } from '../src/domain/send-ledger';

// #329: a reaction is an outbound send like any other. It goes through the ledger, counts
// toward the per-chat cap, is idempotent on retry and is recorded only after the transport
// accepted it.
const CHAT = '201111111329@s.whatsapp.net';
const TARGET = 'customer-msg-1';

const stores: MemoryStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

/** The error a promise rejects with, or undefined when it resolves. */
const rejection = (promise: Promise<unknown>): Promise<unknown> => promise.then(() => undefined, (error: unknown) => error);

type ReactionCall = { chatId: string; messageId: string; emoji: string };

function setup(options: { failReaction?: boolean; offline?: boolean; withReactionTransport?: boolean } = {}) {
  const memory = new MemoryStore({ dataDir: ':memory:' });
  stores.push(memory);
  memory.addMessage({
    id: TARGET, chatId: CHAT, sender: CHAT, text: 'شكرا جدا', timestamp: Date.now(), isFromMe: false, type: 'text',
  });
  memory.setChatMode(CHAT, 'autopilot');
  const reactions: ReactionCall[] = [];
  const published: Array<{ event: string; data: unknown }> = [];
  let texts = 0;
  const service = new SendIntentService({
    memoryStore: memory,
    sendText: async () => ({ messageId: `native-text-${++texts}` }),
    ...(options.withReactionTransport === false ? {} : {
      sendReaction: async (chatId: string, messageId: string, emoji: string) => {
        if (options.failReaction) throw new Error('socket closed mid-send');
        if (options.offline) throw Object.assign(new Error('offline'), { code: 'WHATSAPP_NOT_CONNECTED' });
        reactions.push({ chatId, messageId, emoji });
        return { messageId: `native-reaction-${reactions.length}` };
      },
    }),
    publish: (event, data) => published.push({ event, data }),
    outboundLimits: DEFAULT_OUTBOUND_LIMITS,
  });
  const reaction = (overrides: Partial<SendIntentInput> = {}): SendIntentInput => ({
    sourceKind: 'autopilot', sourceId: `${CHAT}:${TARGET}:reaction`, sourceRevision: 1, actionKind: 'reaction',
    chatId: CHAT, text: '🙏', replyToMessageId: TARGET, policyRevision: 1, ...overrides,
  });
  return { memory, service, reactions, published, reaction };
}

describe('reactions go through the send ledger (#329)', () => {
  it('sends the reaction and records it only after the transport accepted it', async () => {
    const { memory, service, reactions, published, reaction } = setup();

    const result = await service.sendReaction(reaction());

    expect(result.intent.actionKind).toBe('reaction');
    expect(result.intent.state).toBe('accepted');
    expect(reactions).toEqual([{ chatId: CHAT, messageId: TARGET, emoji: '🙏' }]);
    expect(memory.getMessage(CHAT, TARGET)?.reactions).toEqual(['🙏']);
    expect(published).toContainEqual({ event: 'message_reaction', data: { chatId: CHAT, messageId: TARGET, emoji: '🙏' } });
    expect(published.some((p) => p.event === 'new_message')).toBe(false);
    expect(memory.getMessages(CHAT, 10)).toHaveLength(1);
  });

  it('does not send twice when the same reaction is retried', async () => {
    const { service, reactions, reaction } = setup();

    const first = await service.sendReaction(reaction());
    const second = await service.sendReaction(reaction());

    expect(second.intent.id).toBe(first.intent.id);
    expect(reactions).toHaveLength(1);
  });

  it('is refused once the per-chat cap is reached', async () => {
    const { memory, service, reactions, reaction } = setup();
    for (let i = 0; i < DEFAULT_OUTBOUND_LIMITS.maxPerChatPerMinute; i++) {
      await service.sendText({
        sourceKind: 'ui', sourceId: `m-${i}`, sourceRevision: 1, actionKind: 'text', chatId: CHAT, text: `msg ${i}`, policyRevision: 1,
      });
    }

    const refused = await service.sendReaction(reaction());

    expect(refused.intent.state).toBe('failed');
    expect(memory.getSendLedger().getEvents(refused.intent.id).at(-1)?.reason).toBe('rate_limited');
    expect(reactions).toHaveLength(0);
    expect(memory.getMessage(CHAT, TARGET)?.reactions ?? []).toEqual([]);
  });

  it('records and broadcasts nothing when the transport fails', async () => {
    const { memory, service, published, reaction } = setup({ failReaction: true });

    const result = await service.sendReaction(reaction());

    expect(result.intent.state).toBe('uncertain');
    expect(memory.getMessage(CHAT, TARGET)?.reactions ?? []).toEqual([]);
    expect(published.some((p) => p.event === 'message_reaction')).toBe(false);
  });

  it('gives up at once when the transport is offline, so a reaction never arrives late', async () => {
    const { memory, service, reaction } = setup({ offline: true });

    const result = await service.sendReaction(reaction());

    expect(result.intent.state).toBe('failed');
    expect(memory.getSendLedger().getEvents(result.intent.id).at(-1)?.reason).toBe('reaction_not_sent');
    expect(memory.getSendLedger().due(Date.now() + 3_600_000)).toHaveLength(0);
  });

  it('accepts a long emoji sequence that WhatsApp accepts', async () => {
    const { service, reaction } = setup();
    const family = '👨🏻‍👩🏻‍👧🏻‍👦🏻';
    expect(family.length).toBeGreaterThan(16);

    expect((await service.sendReaction(reaction({ text: family }))).intent.state).toBe('accepted');
  });

  it('creates no intent when no transport can send reactions', async () => {
    const { memory, service, reaction } = setup({ withReactionTransport: false });

    expect(await rejection(service.sendReaction(reaction()))).toMatchObject({ message: expect.stringContaining('reaction') });

    expect(memory.getSendLedger().getBySource(reaction())).toBeUndefined();
  });

  it('refuses a reaction without a target message or with text instead of an emoji', async () => {
    const { service, reaction } = setup();

    expect(await rejection(service.sendReaction(reaction({ replyToMessageId: undefined })))).toBeInstanceOf(Error);
    expect(await rejection(service.sendReaction(reaction({ sourceId: 'x-2', text: 'thanks a lot' })))).toBeInstanceOf(Error);
  });

  it('stops an autopilot reaction when the chat left autopilot', async () => {
    const { memory, service, reactions, reaction } = setup();
    memory.setChatMode(CHAT, 'human');

    expect(await rejection(service.sendReaction(reaction()))).toBeInstanceOf(Error);

    expect(reactions).toHaveLength(0);
  });
});
