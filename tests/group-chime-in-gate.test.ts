import { describe, expect, it } from 'bun:test';
import { closeTestRuntime } from './helpers/close-test-runtime';
import { createFableWhatsAppAgent } from '../src/index';
import {
  ANSWER_WINDOW_MS, GROUP_COOLDOWN_MS, GroupChimeInGate, effectiveGroupPolicy, type ChimeInDecision, type GroupPolicy,
} from '../src/agent/group-chime-in-gate';
import { MemoryStore } from '../src/domain/memory-store';
import type { ChatMessage } from '../src/domain/types';

// #292: in groups, a cheap rule decides whether the assistant may speak before any model runs.
const GROUP = '120363000000000001@g.us';
const ALI = '201000000001@s.whatsapp.net';
const MONA = '201000000002@s.whatsapp.net';
const NOW = 1_800_000_000_000;

function groupMessage(text: string, extra: Partial<ChatMessage> = {}): ChatMessage {
  return { id: `g-${crypto.randomUUID()}`, chatId: GROUP, sender: ALI, text, timestamp: NOW, isFromMe: false, type: 'text', ...extra };
}

function decide(policy: GroupPolicy, message: ChatMessage, history: ChatMessage[] = [], now = NOW, assistantName = 'Nour') {
  const gate = new GroupChimeInGate();
  for (const earlier of history) gate.observe(earlier);
  return gate.decide(message, { policy, assistantName, now });
}

describe('group chime-in gate (#292)', () => {
  const cases: Array<[GroupPolicy, ChatMessage, ChimeInDecision]> = [
    ['off', groupMessage('@Nour price?', { mentionsMe: true }), { action: 'wait', reason: 'policy_off' }],
    ['all', groupMessage('good morning all'), { action: 'consider', reason: 'policy_all' }],
    ['mentions_only', groupMessage('good morning all'), { action: 'wait', reason: 'not_addressed' }],
    ['mentions_only', groupMessage('what is the price?'), { action: 'wait', reason: 'not_addressed' }],
    ['mentions_only', groupMessage('@Nour what is the price?', { mentionsMe: true }), { action: 'consider', reason: 'mentioned' }],
    ['mentions_only', groupMessage('yes please', { quotesMe: true }), { action: 'consider', reason: 'quoted_assistant' }],
    ['mentions_only', groupMessage('nour, is the shop open today?'), { action: 'consider', reason: 'named' }],
    ['mentions_only', groupMessage('Nourhan says hi'), { action: 'wait', reason: 'not_addressed' }],
    ['assist', groupMessage('is this still available?', { quotedMessage: { id: 'q0', sender: GROUP, text: 'sofa for sale' } }), { action: 'consider', reason: 'open_question' }],
    ['assist', groupMessage('what is the price?'), { action: 'consider', reason: 'open_question' }],
    ['assist', groupMessage('ok thanks'), { action: 'wait', reason: 'not_addressed' }],
  ];
  it.each(cases)('%s: %o', (policy, message, expected) => {
    expect(decide(policy, message)).toEqual(expected);
  });

  it('waits when another member answers a question asked moments ago', () => {
    const question = groupMessage('what time do you close?', { timestamp: NOW - 20_000 });
    const answer = groupMessage('they close at 10', { sender: MONA });
    expect(decide('assist', answer, [question])).toEqual({ action: 'wait', reason: 'answered_by_member' });
    const late = groupMessage('they close at 10', { sender: MONA, timestamp: NOW + ANSWER_WINDOW_MS });
    expect(decide('assist', late, [question], NOW + ANSWER_WINDOW_MS)).toEqual({ action: 'wait', reason: 'not_addressed' });
  });

  it('recognises a persona name of more than one word', () => {
    expect(decide('mentions_only', groupMessage('Nour  Shop, are you open?'), [], NOW, 'Nour Shop')).toEqual({ action: 'consider', reason: 'named' });
    expect(decide('mentions_only', groupMessage('nour, are you open?'), [], NOW, 'Nour Shop')).toEqual({ action: 'wait', reason: 'not_addressed' });
    expect(decide('mentions_only', groupMessage('يا نوره المحل فاتح؟'), [], NOW, 'نورة')).toEqual({ action: 'consider', reason: 'named' });
  });

  it('still considers a new question from another member right after an earlier one', () => {
    const first = groupMessage('what time do you close?', { timestamp: NOW - 60_000 });
    const second = groupMessage('do you deliver to Maadi?', { sender: MONA });
    expect(decide('assist', second, [first])).toEqual({ action: 'consider', reason: 'open_question' });
  });

  it('treats a question as answered once, not every later message in the window', () => {
    const question = groupMessage('what time do you close?', { timestamp: NOW - 30_000 });
    const answer = groupMessage('at 10', { sender: MONA, timestamp: NOW - 20_000 });
    const gate = new GroupChimeInGate();
    gate.observe(question);
    expect(gate.decide(answer, { policy: 'assist', assistantName: 'Nour', now: answer.timestamp })).toEqual({ action: 'wait', reason: 'answered_by_member' });
    gate.observe(answer);
    const aside = groupMessage('lol ok', { sender: '201000000003@s.whatsapp.net' });
    expect(gate.decide(aside, { policy: 'assist', assistantName: 'Nour', now: NOW })).toEqual({ action: 'wait', reason: 'not_addressed' });
    expect(gate.knows(GROUP)).toBe(true);
    expect(gate.knows('120363000000000099@g.us')).toBe(false);
  });

  it('waits when a member replies to another member\'s question', () => {
    const reply = groupMessage('around 10', { sender: MONA, quotedMessage: { id: 'q1', sender: ALI, text: 'when do you close?' } });
    expect(decide('assist', reply)).toEqual({ action: 'wait', reason: 'answered_by_member' });
  });

  it('keeps quiet for a while after speaking unless mentioned', () => {
    const spoke = groupMessage('Our hours are 9 to 10', { isFromMe: true, sender: 'me', timestamp: NOW - 60_000 });
    expect(decide('assist', groupMessage('and on Friday?'), [spoke])).toEqual({ action: 'wait', reason: 'cooldown' });
    expect(decide('assist', groupMessage('@Nour and on Friday?', { mentionsMe: true }), [spoke])).toEqual({ action: 'consider', reason: 'mentioned' });
    const later = NOW - 60_000 + GROUP_COOLDOWN_MS;
    expect(decide('assist', groupMessage('and on Friday?', { timestamp: later }), [spoke], later)).toEqual({ action: 'consider', reason: 'open_question' });
  });

  it('treats a group seen before the gate as the old behaviour and a new group as mentions only', () => {
    expect(effectiveGroupPolicy(undefined)).toBe('mentions_only');
    expect(effectiveGroupPolicy({ groupPolicy: undefined })).toBe('all');
    expect(effectiveGroupPolicy({ groupPolicy: 'off' })).toBe('off');
  });
});

describe('group policy storage (#292)', () => {
  it('stores mentions only for a new group and keeps an owner choice', () => {
    const memory = new MemoryStore({ dataDir: ':memory:' });
    try {
      memory.addMessage(groupMessage('hello'));
      expect(memory.getChat(GROUP)?.groupPolicy).toBe('mentions_only');
      memory.setGroupPolicy(GROUP, 'assist');
      memory.addMessage(groupMessage('again'));
      expect(memory.getChat(GROUP)?.groupPolicy).toBe('assist');
      memory.addMessage({ ...groupMessage('direct'), chatId: ALI });
      expect(memory.getChat(ALI)?.groupPolicy).toBeUndefined();

      const other = '120363000000000002@g.us';
      memory.setChatMode(other, 'copilot');
      memory.addMessage({ ...groupMessage('first'), chatId: other });
      expect(memory.getChat(other)?.groupPolicy).toBe('mentions_only');
    } finally {
      memory.close();
    }
  });
});

async function inboundHarness() {
  const agent = await createFableWhatsAppAgent({ dataDir: ':memory:', autoConnect: false });
  const { whatsappClient } = agent;
  if (!whatsappClient) throw new Error('Expected the Baileys transport');
  const handler: unknown = Reflect.get(whatsappClient, 'onMessageCallback');
  if (typeof handler !== 'function') throw new Error('Expected onMessageCallback');
  const deliver = async (message: ChatMessage) => { await handler(message, { historical: false }); };
  return { agent, deliver, handler };
}

describe('group gate in the inbound path (#292)', () => {

  it('stores a plain message in a new group without starting a reply, and starts one for a mention', async () => {
    const { agent, deliver } = await inboundHarness();
    try {
      const plain = groupMessage('good morning', { timestamp: Date.now() });
      await deliver(plain);
      expect(agent.memoryStore.getMessage(GROUP, plain.id)?.text).toBe('good morning');
      expect(agent.burstAccumulator.hasPending(GROUP)).toBe(false);

      await deliver(groupMessage('@Nour price?', { mentionsMe: true, timestamp: Date.now() }));
      expect(agent.burstAccumulator.hasPending(GROUP)).toBe(true);
    } finally {
      await closeTestRuntime(agent);
    }
  });

  it('starts the cooldown from the assistant\'s own reply, which WhatsApp echoes back as history', async () => {
    const { agent, deliver, handler } = await inboundHarness();
    try {
      await deliver(groupMessage('hello', { timestamp: Date.now() }));
      agent.memoryStore.setGroupPolicy(GROUP, 'assist');
      await handler(groupMessage('We open at 9', { isFromMe: true, sender: 'me', timestamp: Date.now() }), { historical: true });
      await deliver(groupMessage('and on Friday?', { sender: MONA, timestamp: Date.now() }));
      expect(agent.burstAccumulator.hasPending(GROUP)).toBe(false);
    } finally {
      await closeTestRuntime(agent);
    }
  });

  it('reads recent group activity from the stored chat the first time it sees a group, as after a restart', async () => {
    const { agent, deliver } = await inboundHarness();
    try {
      agent.memoryStore.addMessage(groupMessage('We open at 9', { isFromMe: true, sender: 'me', timestamp: Date.now() - 60_000 }));
      agent.memoryStore.setGroupPolicy(GROUP, 'assist');
      await deliver(groupMessage('and on Friday?', { sender: MONA, timestamp: Date.now() }));
      expect(agent.burstAccumulator.hasPending(GROUP)).toBe(false);
    } finally {
      await closeTestRuntime(agent);
    }
  });

  it('lets the owner set a group policy through the API', async () => {
    const { agent, deliver } = await inboundHarness();
    try {
      await deliver(groupMessage('hello', { timestamp: Date.now() }));
      const res = await agent.app.request(`/api/chats/${encodeURIComponent(GROUP)}/group-policy`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ policy: 'off' }),
      });
      expect(res.status).toBe(200);
      expect(agent.memoryStore.getChat(GROUP)?.groupPolicy).toBe('off');

      const invalid = await agent.app.request(`/api/chats/${encodeURIComponent(GROUP)}/group-policy`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ policy: 'loud' }),
      });
      expect(invalid.status).toBe(400);
      const direct = await agent.app.request(`/api/chats/${encodeURIComponent(ALI)}/group-policy`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ policy: 'off' }),
      });
      expect(direct.status).toBe(400);
    } finally {
      await closeTestRuntime(agent);
    }
  });
});
