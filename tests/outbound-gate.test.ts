import { afterEach, describe, expect, it, setSystemTime } from 'bun:test';
import { MemoryStore } from '../src/domain/memory-store';
import { DEFAULT_OUTBOUND_LIMITS, outboundLimitsFromEnv, SendIntentService } from '../src/domain/send-intent-service';
import type { SendIntentInput } from '../src/domain/send-ledger';

// WA-AUDIT-06 (#245): every ledger send passes one gate. The per-chat cap covers all sources;
// the 30 s duplicate window covers automated sources, and people get a 3 s double-click debounce.
const CHAT = '201111111111@s.whatsapp.net';
const START = new Date('2026-12-12T08:00:00.000Z');

const stores: MemoryStore[] = [];
afterEach(() => {
  setSystemTime();
  for (const store of stores.splice(0)) store.close();
});

function advance(ms: number) {
  setSystemTime(new Date(Date.now() + ms));
}

function setup() {
  setSystemTime(START);
  const memory = new MemoryStore({ dataDir: ':memory:' });
  stores.push(memory);
  const transported: string[] = [];
  const service = new SendIntentService({
    memoryStore: memory,
    sendText: async (_chatId, text) => {
      transported.push(text);
      return { messageId: `native-${transported.length}` };
    },
    outboundLimits: DEFAULT_OUTBOUND_LIMITS,
  });
  let n = 0;
  const send = (overrides: Partial<SendIntentInput> = {}) => {
    n += 1;
    return service.sendText({
      sourceKind: 'ui', sourceId: `mutation-${n}`, sourceRevision: 1, actionKind: 'text',
      chatId: CHAT, text: `message ${n}`, policyRevision: 1, ...overrides,
    });
  };
  return { memory, transported, send };
}

function lastReason(memory: MemoryStore, intentId: string): string | undefined {
  return memory.getSendLedger().getEvents(intentId).at(-1)?.reason;
}

describe('outbound gate (WA-AUDIT-06, #245)', () => {
  it('refuses the 21st send to one chat inside a minute and records the reason', async () => {
    const { memory, transported, send } = setup();
    for (let i = 0; i < 20; i++) expect((await send()).intent.state).toBe('accepted');

    const refused = await send();

    expect(refused.intent.state).toBe('failed');
    expect(lastReason(memory, refused.intent.id)).toBe('rate_limited');
    expect(transported).toHaveLength(20);
  });

  it('counts every source toward the cap, including MCP sends', async () => {
    const { memory, send } = setup();
    for (let i = 0; i < 20; i++) await send({ sourceKind: 'mcp' });

    const manual = await send({ sourceKind: 'ui' });

    expect(lastReason(memory, manual.intent.id)).toBe('rate_limited');
  });

  it('allows sending again once the minute has passed', async () => {
    const { send } = setup();
    for (let i = 0; i < 20; i++) await send();
    advance(60_001);

    expect((await send()).intent.state).toBe('accepted');
  });

  it('suppresses the same automated text to the same chat for 30 seconds', async () => {
    const { memory, transported, send } = setup();
    await send({ sourceKind: 'mcp', text: 'Your order shipped' });

    advance(20_000);
    const repeat = await send({ sourceKind: 'mcp', text: '  your ORDER shipped ' });
    expect(repeat.intent.state).toBe('failed');
    expect(lastReason(memory, repeat.intent.id)).toBe('duplicate_suppressed');

    advance(11_000);
    expect((await send({ sourceKind: 'mcp', text: 'Your order shipped' })).intent.state).toBe('accepted');
    expect(transported).toEqual(['Your order shipped', 'Your order shipped']);
  });

  it('debounces a repeated manual send only for 3 seconds', async () => {
    const { memory, send } = setup();
    await send({ text: 'ok' });

    advance(1_000);
    const doubleClick = await send({ text: 'ok' });
    expect(lastReason(memory, doubleClick.intent.id)).toBe('duplicate_suppressed');

    advance(2_500);
    expect((await send({ text: 'ok' })).intent.state).toBe('accepted');
  });

  it('reads MAX_MESSAGES_PER_CHAT_PER_MINUTE and ignores invalid values', () => {
    expect(outboundLimitsFromEnv({ MAX_MESSAGES_PER_CHAT_PER_MINUTE: '5' }).maxPerChatPerMinute).toBe(5);
    for (const value of [undefined, '0', '-3', '2.5', 'many', '500']) {
      expect(outboundLimitsFromEnv({ MAX_MESSAGES_PER_CHAT_PER_MINUTE: value }).maxPerChatPerMinute).toBe(20);
    }
  });
});
