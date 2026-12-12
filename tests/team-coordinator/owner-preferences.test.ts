import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DualMemoryManager } from '../../src/domain/learning-memory';
import { ReflectionEngine } from '../../src/ai/reflection-engine';
import { GeminiClient } from '../../src/ai/gemini-client';
import { Hono } from 'hono';
import { CeoExecutiveSettingsStore } from '../../src/agent/team-coordinator/executive/ceo-settings';
import { CeoCommandHandler } from '../../src/agent/team-coordinator/executive/ceo-command-handler';
import { FollowUpAutopilot } from '../../src/agent/team-coordinator/executive/followup-autopilot';
import { recordDraftDecision } from '../../src/agent/team-coordinator/executive/owner-preferences';
import { MemoryStore } from '../../src/domain/memory-store';
import type { AgentDraft, ChatMessage } from '../../src/domain/types';
import { registerCeoExecutiveSettingsRoutes } from '../../src/server/team-coordinator-executive-routes';
import { createApiServer } from '../../src/server/api';
import { SSEBroadcaster } from '../../src/server/sse';
import { ModeratorAgent } from '../../src/ai/moderator-agent';
import { WhatsAppSocketClient } from '../../src/transport/whatsapp-socket';
import { ReflectionWorker } from '../../src/agent/reflection-worker';

// #308: the owner's edits to executive drafts (commands to staff, nudges) teach the executive
// assistant how the owner writes to the team. They never reach the customer-reply learning of the
// employee's chat, and the owner sees and deletes every preference.
const CEO = '201000000009@s.whatsapp.net';
const EMPLOYEE = '201000000002@s.whatsapp.net';
const opened: Array<{ close: () => void }> = [];
afterEach(() => { for (const resource of opened.splice(0)) resource.close(); });

function message(chatId: string, text: string): ChatMessage {
  return { id: `m-${crypto.randomUUID()}`, chatId, sender: chatId, text, timestamp: Date.now(), isFromMe: false, type: 'text' };
}

function stores() {
  const store = new CeoExecutiveSettingsStore(':memory:');
  store.updateSettings({ ceoPhone: '+201000000009', executionMode: 'approval', autoFollowUpEnabled: true });
  const memoryStore = new MemoryStore({ dataDir: ':memory:' });
  opened.push(store, memoryStore);
  return { store, memoryStore };
}

/** A CEO command in approval mode; the model call's prompt is kept for the test. */
async function commandDraft(f: ReturnType<typeof stores>, prompts: string[] = []) {
  const handler = new CeoCommandHandler({
    store: f.store,
    memoryStore: f.memoryStore,
    geminiClient: {
      generateContent: async (contents) => {
        prompts.push(JSON.stringify(contents));
        return { text: JSON.stringify({ isExecutiveCommand: true, targetPhone: '+201000000002', employeeName: 'Sara', messageToSend: 'Hi Sara, where is the deck?', taskSummary: 'Q1 deck' }) };
      },
    },
    sendDirectMessage: async () => {},
    publishSse: () => {},
  });
  await handler.tryHandle(message(CEO, 'follow up with Sara on the Q1 deck'));
  const draft = f.memoryStore.getPendingDrafts().find((pending) => pending.chatId === EMPLOYEE);
  if (!draft) throw new Error('Expected the command draft');
  return { handler, draft };
}

function feedbackSpy() {
  const calls: unknown[] = [];
  return { calls, worker: { recordModerationFeedback: (feedback: unknown) => { calls.push(feedback); } } };
}

const customerDraft: AgentDraft = {
  id: 'draft-customer', chatId: '201011112222@s.whatsapp.net', incomingMessageId: 'in-1', incomingText: 'بكام؟',
  proposedReply: 'السعر في الكتالوج', reasoning: 'r', confidence: 0.9, status: 'pending', createdAt: Date.now(),
};

describe('executive drafts carry their origin (#308)', () => {
  it('marks a CEO command draft as executive, with its purpose and employee', async () => {
    const f = stores();
    const { draft } = await commandDraft(f);
    expect(draft.executive).toEqual({ purpose: 'command', employeeChatId: EMPLOYEE });
    expect(f.memoryStore.getDraft(draft.id)?.executive).toEqual({ purpose: 'command', employeeChatId: EMPLOYEE });
  });

  it('marks a nudge draft as executive', async () => {
    const f = stores();
    // Noon UTC, outside the default quiet hours.
    const start = Date.UTC(2026, 11, 14, 12, 0, 0);
    f.store.updateSettings({ nudgeIntervalsMinutes: [1], timeZone: 'UTC' });
    f.store.upsertFollowUpThread({ chatId: EMPLOYEE, employeeName: 'Sara', taskSummary: 'Q1 deck', ceoChatId: CEO, nextNudgeAt: start - 1000 }, start - 60_000);
    const autopilot = new FollowUpAutopilot({ store: f.store, memoryStore: f.memoryStore, sendDirectMessage: async () => {}, publishSse: () => {}, now: () => start });
    await autopilot.tick();
    const nudge = f.memoryStore.getPendingDrafts().find((pending) => pending.chatId === EMPLOYEE);
    expect(nudge?.executive?.purpose).toBe('nudge');
  });
});

describe('recording the owner\'s decision on a draft (#308)', () => {
  it('records an edit to an executive draft for the executive assistant, not for the employee chat', async () => {
    const f = stores();
    const { draft } = await commandDraft(f);
    const spy = feedbackSpy();
    recordDraftDecision({ draft, outcome: 'approved', revisedReply: 'Sara, the deck by 3 please', reflectionWorker: spy.worker, preferences: f.store.preferences });
    expect(spy.calls).toEqual([]);
    expect(f.store.preferences.listEdits()).toEqual([
      expect.objectContaining({ draftId: draft.id, purpose: 'command', employeeChatId: EMPLOYEE, original: 'Hi Sara, where is the deck?', revised: 'Sara, the deck by 3 please' }),
    ]);
  });

  it('records nothing for an executive draft approved as is or rejected', async () => {
    const f = stores();
    const { draft } = await commandDraft(f);
    const spy = feedbackSpy();
    recordDraftDecision({ draft, outcome: 'approved', revisedReply: draft.proposedReply, reflectionWorker: spy.worker, preferences: f.store.preferences });
    recordDraftDecision({ draft, outcome: 'rejected', reflectionWorker: spy.worker, preferences: f.store.preferences });
    expect(spy.calls).toEqual([]);
    expect(f.store.preferences.listEdits()).toEqual([]);
  });

  it('keeps customer drafts on the customer-reply learning', () => {
    const f = stores();
    const spy = feedbackSpy();
    recordDraftDecision({ draft: customerDraft, outcome: 'approved', revisedReply: 'السعر 300 جنيه', reflectionWorker: spy.worker, preferences: f.store.preferences });
    recordDraftDecision({ draft: customerDraft, outcome: 'approved', revisedReply: customerDraft.proposedReply, reflectionWorker: spy.worker, preferences: f.store.preferences });
    recordDraftDecision({ draft: customerDraft, outcome: 'rejected', reflectionWorker: spy.worker, preferences: f.store.preferences });
    expect(spy.calls).toEqual([
      expect.objectContaining({ chatId: customerDraft.chatId, feedbackType: 'edited', revisedReply: 'السعر 300 جنيه' }),
      expect.objectContaining({ chatId: customerDraft.chatId, feedbackType: 'approved' }),
      expect.objectContaining({ chatId: customerDraft.chatId, feedbackType: 'rejected' }),
    ]);
    expect(f.store.preferences.listEdits()).toEqual([]);
  });

  it('records no edit when the owner turned learning off', async () => {
    const f = stores();
    const { draft } = await commandDraft(f);
    f.store.preferences.setLearning(false);
    recordDraftDecision({ draft, outcome: 'approved', revisedReply: 'Sara, the deck by 3 please', preferences: f.store.preferences });
    expect(f.store.preferences.listEdits()).toEqual([]);
  });
});

describe('the owner\'s preferences in the executive prompt (#308)', () => {
  it('puts the owner\'s tone and content preferences into the router prompt, and drops a deleted one', async () => {
    const f = stores();
    const tone = f.store.preferences.setPreference({ type: 'tone', text: 'Short messages, no greetings' });
    f.store.preferences.setPreference({ type: 'content', employeeChatId: EMPLOYEE, text: 'Never mention the deadline in the first message to Sara' });
    const prompts: string[] = [];
    await commandDraft(f, prompts);
    expect(prompts[0]).toContain('Short messages, no greetings');
    expect(prompts[0]).toContain('Never mention the deadline in the first message to Sara');

    f.store.preferences.deletePreference(tone.id);
    const after: string[] = [];
    await commandDraft(f, after);
    expect(after[0]).not.toContain('Short messages, no greetings');
  });

  it('keeps one text per type and employee, and refuses an empty or oversized one', () => {
    const f = stores();
    f.store.preferences.setPreference({ type: 'tone', text: 'Formal' });
    f.store.preferences.setPreference({ type: 'tone', text: 'Friendly and short' });
    expect(f.store.preferences.listPreferences()).toEqual([expect.objectContaining({ type: 'tone', employeeChatId: null, text: 'Friendly and short' })]);
    expect(() => f.store.preferences.setPreference({ type: 'tone', text: '  ' })).toThrow();
    expect(() => f.store.preferences.setPreference({ type: 'tone', text: 'x'.repeat(501) })).toThrow();
  });
});

function app(store: CeoExecutiveSettingsStore) {
  const routes = new Hono();
  registerCeoExecutiveSettingsRoutes(routes, (c) => c.req.header('x-test-owner') === 'yes', store);
  const prefix = '/api/team-coordinator/v1/executive';
  return (path: string, method = 'GET', body?: unknown, owner = true) => routes.request(prefix + path, {
    method,
    headers: { 'content-type': 'application/json', ...(owner ? { 'x-test-owner': 'yes' } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

describe('preference routes (#308)', () => {

  it('lets the owner list, write, delete preferences and stop learning', async () => {
    const f = stores();
    const req = app(f.store);
    expect((await req('/preferences', 'GET', undefined, false)).status).toBe(401);
    const put = await req('/preferences', 'PUT', { type: 'tone', text: 'Short messages' });
    expect(put.status).toBe(200);
    const listed: unknown = await (await req('/preferences')).json();
    expect(listed).toMatchObject({ learning: true, preferences: [{ type: 'tone', text: 'Short messages' }] });
    expect((await req('/preferences', 'PUT', { type: 'mood', text: 'x' })).status).toBe(400);
    const [preference] = f.store.preferences.listPreferences();
    expect((await req(`/preferences/${preference?.id ?? ''}`, 'DELETE')).status).toBe(200);
    expect(f.store.preferences.listPreferences()).toEqual([]);
    expect((await req('/preferences/learning', 'PUT', { enabled: false })).status).toBe(200);
    expect(f.store.preferences.isLearning()).toBe(false);
  });
});

function reflectionSpy(memoryStore: MemoryStore) {
  const dir = mkdtempSync(join(tmpdir(), 'wa-308-'));
  opened.push({ close: () => rmSync(dir, { recursive: true, force: true }) });
  const gemini = new GeminiClient({ apiKey: 'test-key' });
  spyOn(gemini, 'generateContent').mockResolvedValue({ text: '{}' });
  const memoryManager = new DualMemoryManager({ storageDir: dir, persistSqlite: false });
  const worker = new ReflectionWorker({ memoryStore, memoryManager, reflectionEngine: new ReflectionEngine(gemini, memoryManager) });
  const feedback: unknown[] = [];
  spyOn(worker, 'recordModerationFeedback').mockImplementation((event) => { feedback.push(event); });
  return { worker, feedback };
}

function apiFor(f: ReturnType<typeof stores>, worker: ReflectionWorker) {
  const socket = new WhatsAppSocketClient();
  spyOn(socket, 'getState').mockReturnValue({ state: 'connected', updatedAt: Date.now() });
  spyOn(socket, 'sendMessage').mockResolvedValue({ messageId: `out-${crypto.randomUUID()}` });
  return createApiServer({
    memoryStore: f.memoryStore,
    whatsappClient: socket,
    moderatorAgent: new ModeratorAgent({ generateContent: async () => ({ text: '{}' }) }, f.memoryStore),
    sse: new SSEBroadcaster(),
    reflectionWorker: worker,
    ceoSettings: f.store,
  });
}

describe('the draft routes (#308)', () => {
  it('learns an edited executive draft for the executive assistant and nothing for the employee chat', async () => {
    const f = stores();
    const { draft } = await commandDraft(f);
    const spy = reflectionSpy(f.memoryStore);
    const response = await apiFor(f, spy.worker).request(`/api/drafts/${draft.id}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ replyText: 'Sara, the deck by 3 please' }),
    });
    expect(response.status).toBeLessThan(300);
    expect(spy.feedback).toEqual([]);
    expect(f.store.preferences.listEdits()).toEqual([expect.objectContaining({ purpose: 'command', revised: 'Sara, the deck by 3 please' })]);
  });

  it('records no customer feedback when an executive draft is rejected', async () => {
    const f = stores();
    const { draft } = await commandDraft(f);
    const spy = reflectionSpy(f.memoryStore);
    expect((await apiFor(f, spy.worker).request(`/api/drafts/${draft.id}/reject`, { method: 'POST' })).status).toBe(200);
    expect(spy.feedback).toEqual([]);
  });
});
