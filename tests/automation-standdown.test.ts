import { describe, expect, it } from 'bun:test';
import { AgentTurnCoordinator } from '../src/agent/turn-coordinator';
import { AUTOMATION_STANDDOWN_REASON, shouldStandDownForAutomation, standDownTrace } from '../src/domain/automation-standdown';
import type { ModeratorAgent } from '../src/ai/moderator-agent';
import type { MemoryStore } from '../src/domain/memory-store';
import type { AutonomousOperator } from '../src/agent/autonomous-operator';
import type { AgentDraft, ChatMessage } from '../src/domain/types';

// #415: one customer message gets one answer. A deterministic automation that already replied
// takes the turn; the model's reply is kept as a draft instead of being sent.

const msg: ChatMessage = {
  id: 'inbound-415',
  chatId: '201010000000@s.whatsapp.net',
  sender: 'contact',
  text: 'مواعيد العمل إيه؟',
  type: 'text',
  timestamp: 1,
  isFromMe: false
};

const agentReply: Awaited<ReturnType<ModeratorAgent['processInboundMessage']>> = {
  decision: { action: 'reply', intent: 'general_faq', replyText: 'من 9 لـ 5', confidence: 1, reasoning: 'base', simulatedDelayMs: 0 },
  shouldSendImmediately: true
};

function makeCoordinator(options: { saveDraftThrows?: boolean } = {}) {
  const drafts: AgentDraft[] = [];
  const moderator: Pick<ModeratorAgent, 'processInboundMessage'> = { processInboundMessage: async () => agentReply };
  const memory: Pick<MemoryStore, 'getChat' | 'saveDraft'> = {
    getChat: (chatId) => ({ id: chatId, name: 'Test', lastMessage: '', lastTimestamp: 1, unreadCount: 0, isGroup: false, agentMode: 'autopilot' }),
    saveDraft: (draft) => {
      if (options.saveDraftThrows) throw new Error('disk full');
      drafts.push(draft);
    }
  };
  // The operator is unused here (it is only consulted for an enabled brand on autopilot).
  const operator: Pick<AutonomousOperator, 'resolve'> = { resolve: async () => ({ status: 'waiting_provider', reply: '', workflowId: 'flow', evidence: [] }) };
  return { coordinator: new AgentTurnCoordinator({ moderator, memory, operator, brandId: 'shop_1', enabled: false }), drafts };
}

describe('a deterministic automation stands the model down (#415)', () => {
  it('keeps the model reply as a draft when the automation already replied', async () => {
    const { coordinator, drafts } = makeCoordinator();
    const result = await coordinator.processInboundMessage(msg, { automationReplied: true });
    expect(result.shouldSendImmediately).toBe(false);
    expect(result.decision.action).toBe('draft');
    expect(result.decision.reasoning).toContain(AUTOMATION_STANDDOWN_REASON);
    expect(result.draftCreated?.proposedReply).toBe('من 9 لـ 5');
    expect(drafts.length).toBe(1);
  });

  it('leaves the turn alone when the automation only tagged or staged the chat', async () => {
    const { coordinator, drafts } = makeCoordinator();
    const result = await coordinator.processInboundMessage(msg, { automationReplied: false });
    expect(result.shouldSendImmediately).toBe(true);
    expect(result.decision.action).toBe('reply');
    expect(drafts.length).toBe(0);
  });

  it('sends nothing when the stand-down draft cannot be saved', async () => {
    const { coordinator } = makeCoordinator({ saveDraftThrows: true });
    const result = await coordinator.processInboundMessage(msg, { automationReplied: true });
    expect(result.shouldSendImmediately).toBe(false);
    expect(result.draftCreated).toBeUndefined();
    expect(result.decision.reasoning).toContain(AUTOMATION_STANDDOWN_REASON);
  });
});

describe('the stand-down rule itself (#415)', () => {
  it('needs an automation reply, a ready turn and something to send', () => {
    expect(shouldStandDownForAutomation({ automationReplied: true, shouldSendImmediately: true, hasReply: true })).toBe(true);
    expect(shouldStandDownForAutomation({ automationReplied: false, shouldSendImmediately: true, hasReply: true })).toBe(false);
    expect(shouldStandDownForAutomation({ automationReplied: true, shouldSendImmediately: false, hasReply: true })).toBe(false);
    expect(shouldStandDownForAutomation({ automationReplied: true, shouldSendImmediately: true, hasReply: false })).toBe(false);
  });
});

describe('the stand-down trace the cockpit reads (#415)', () => {
  const base = { chatId: 'c1', messageId: 'm1', draftId: 'd1' };

  it('reports a stand-down from the settled decision, with the draft that holds the reply', () => {
    const trace = standDownTrace({ ...base, action: 'draft', reasoning: `base | stood down: ${AUTOMATION_STANDDOWN_REASON}` });
    expect(trace).toEqual({ chatId: 'c1', messageId: 'm1', reason: AUTOMATION_STANDDOWN_REASON, draftId: 'd1' });
  });

  it('reports nothing when the turn sent or the reason is absent', () => {
    expect(standDownTrace({ ...base, action: 'reply', reasoning: `base | stood down: ${AUTOMATION_STANDDOWN_REASON}` })).toBeNull();
    expect(standDownTrace({ ...base, action: 'draft', reasoning: 'held for the owner' })).toBeNull();
  });
});
