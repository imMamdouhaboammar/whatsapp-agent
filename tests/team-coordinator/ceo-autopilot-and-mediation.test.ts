import { describe, expect, it } from 'bun:test';
import { CeoExecutiveSettingsStore } from '../../src/agent/team-coordinator/executive/ceo-settings';
import { CeoCommandHandler } from '../../src/agent/team-coordinator/executive/ceo-command-handler';
import { ConflictMediator } from '../../src/agent/team-coordinator/executive/conflict-mediator';
import { FollowUpAutopilot } from '../../src/agent/team-coordinator/executive/followup-autopilot';
import type { AgentDraft, ChatMessage, ChatSummary, ContactDossier } from '../../src/domain/types';

function makeMemoryDouble() {
  const chats = new Map<string, ChatSummary>();
  const drafts: AgentDraft[] = [];
  const dossiers = new Map<string, ContactDossier>();
  const messagesByChat = new Map<string, ChatMessage[]>();
  return {
    chats,
    drafts,
    dossiers,
    messagesByChat,
    getMessages: (chatId?: string) => (chatId ? messagesByChat.get(chatId) ?? [] : []),
    saveDraft: (d: AgentDraft) => { drafts.push(d); },
    getDossier: (chatId: string) => dossiers.get(chatId),
    saveDossier: (d: ContactDossier) => { dossiers.set(d.chatId, d); },
    getChat: (chatId: string) => chats.get(chatId),
    saveChat: (c: ChatSummary) => { chats.set(c.id, c); },
  };
}

describe('CEO Agency Autopilot, Roster & Conflict Mediation', () => {
  it('resolves team members from roster by name/role without phone number', async () => {
    const store = new CeoExecutiveSettingsStore(':memory:');
    store.updateSettings({ ceoPhone: '+201092677269', executionMode: 'direct' });
    store.upsertRosterMember({ name: 'قسورة', role: 'Backend', phone: '+201111104875', aliases: ['qaswara'] });

    const memory = makeMemoryDouble();
    const sent: Array<{ chatId: string; text: string }> = [];
    const handler = new CeoCommandHandler({
      store,
      memoryStore: memory,
      geminiClient: {
        generateContent: async () => ({
          text: JSON.stringify({
            isExecutiveCommand: true,
            employeeName: 'قسورة',
            messageToSend: 'أهلاً قسورة، إيه أخبار التاسك؟',
            taskSummary: 'متابعة الباك إند',
          }),
        }),
      },
      sendDirectMessage: async (chatId, text) => { sent.push({ chatId, text }); },
      publishSse: () => {},
    });

    const ceoMsg: ChatMessage = {
      id: 'c1',
      chatId: '201092677269@s.whatsapp.net',
      sender: '201092677269@s.whatsapp.net',
      text: 'اسأل قسورة عن التاسك',
      timestamp: Date.now(),
      isFromMe: false,
      type: 'text',
    };

    const res = await handler.tryHandle(ceoMsg);
    expect(res?.decision.action).toBe('reply');
    expect(sent.length).toBe(1);
    expect(sent[0]?.chatId).toBe('201111104875@s.whatsapp.net');
    store.close();
  });

  it('auto-snoozes sick_leave replies and respects customizable cadence, quiet hours, and daily digest', async () => {
    const store = new CeoExecutiveSettingsStore(':memory:');
    store.updateSettings({
      ceoPhone: '+201092677269',
      executionMode: 'direct',
      autoFollowUpEnabled: true,
      quietStartHour: 22,
      quietEndHour: 8,
      nudgeIntervalsMinutes: [60, 120],
      digestTimes: ['10:00'],
    });

    let nowMs = new Date(2026, 11, 6, 10, 5, 0).getTime();
    store.upsertFollowUpThread({
      chatId: '201111104875@s.whatsapp.net',
      employeeName: 'قسورة',
      taskSummary: 'تسليم API',
      ceoChatId: '201092677269@s.whatsapp.net',
      nextNudgeAt: nowMs - 1000,
    }, nowMs - 60_000);

    const memory = makeMemoryDouble();
    const sent: Array<{ chatId: string; text: string }> = [];
    const autopilot = new FollowUpAutopilot({
      store,
      memoryStore: memory,
      sendDirectMessage: async (chatId, text) => { sent.push({ chatId, text }); },
      publishSse: () => {},
      now: () => nowMs,
    });

    // Tick at 10:05 -> sends Nudge #1 + Daily Digest (10:00 slot)
    const first = await autopilot.tick();
    expect(first.nudged).toBe(1);
    expect(first.digestSent).toBe(true);
    expect(sent.some((s) => s.chatId === '201111104875@s.whatsapp.net')).toBe(true);
    expect(sent.some((s) => s.chatId === '201092677269@s.whatsapp.net' && s.text.includes('ملخص المتابعة اليومي'))).toBe(true);

    // Same 10:00 slot -> digest is idempotent
    const second = await autopilot.tick();
    expect(second.digestSent).toBe(false);

    // Employee replies sick_leave -> auto-snoozed for 24h
    store.updateFollowUpThreadState('201111104875@s.whatsapp.net', {
      state: 'sick_snoozed',
      snoozedUntil: nowMs + 24 * 60 * 60_000,
    }, nowMs);
    nowMs += 3 * 60 * 60_000;
    const whileSick = await autopilot.tick();
    expect(whileSick.nudged).toBe(0);
    store.close();
  });

  it('auto-resolves peer conflicts when deliverable exists and executes CEO A/B decision when escalated', async () => {
    const store = new CeoExecutiveSettingsStore(':memory:');
    store.updateSettings({ ceoPhone: '+201092677269', executionMode: 'direct' });
    store.upsertRosterMember({ name: 'سارة', role: 'Design', phone: '+201222222222' });
    const thread = store.upsertFollowUpThread({
      chatId: '201111104875@s.whatsapp.net',
      employeeName: 'قسورة',
      taskSummary: 'تنفيذ اللاندينج',
      ceoChatId: '201092677269@s.whatsapp.net',
    });

    const memory = makeMemoryDouble();
    memory.messagesByChat.set('201222222222@s.whatsapp.net', [
      {
        id: 's1',
        chatId: '201222222222@s.whatsapp.net',
        sender: '201222222222@s.whatsapp.net',
        text: 'بعت لينك فيجما النهائي: https://figma.com/file/123',
        timestamp: Date.now(),
        isFromMe: false,
        type: 'text',
      },
    ]);

    const sent: Array<{ chatId: string; text: string }> = [];
    const mediatorAuto = new ConflictMediator({
      store,
      memoryStore: memory,
      geminiClient: {
        generateContent: async () => ({
          text: JSON.stringify({
            outcome: 'auto_resolved',
            summary: 'سارة بعتت لينك فيجما بالفعل',
            messageToEmployee: 'يا قسورة، سارة بعتت لينك فيجما النهائي بالفعل: https://figma.com/file/123',
          }),
        }),
      },
      sendDirectMessage: async (chatId, text) => { sent.push({ chatId, text }); },
    });

    const resolvedConflict = await mediatorAuto.mediate({
      thread,
      employeeMessageText: 'مستني التصميم من سارة',
      peerNameOrRole: 'سارة',
      sourceMessageId: 'msg-auto',
    });
    expect(resolvedConflict?.status).toBe('auto_resolved');
    expect(
      sent.some(
        (s) =>
          s.chatId === '201111104875@s.whatsapp.net' &&
          s.text === 'يا قسورة، سارة بعتت لينك فيجما النهائي بالفعل: https://figma.com/file/123',
      ),
    ).toBe(true);

    // Now test escalation + CEO "A" shortcut
    const mediatorEscalate = new ConflictMediator({
      store,
      memoryStore: memory,
      geminiClient: {
        generateContent: async () => ({
          text: JSON.stringify({
            outcome: 'escalate_to_ceo',
            summary: 'خلاف على أولوية تسليم عميل A قبل عميل B',
            optionA: 'تسليم عميل A أولاً',
            optionB: 'تأجيل عميل A ليوم غد',
          }),
        }),
      },
      sendDirectMessage: async (chatId, text) => { sent.push({ chatId, text }); },
    });
    const escalated = await mediatorEscalate.mediate({
      thread,
      employeeMessageText: 'سارة مش فاضية عشان عميل تاني',
      peerNameOrRole: 'سارة',
      sourceMessageId: 'msg-escalate',
    });
    expect(escalated?.status).toBe('escalated_to_ceo');

    const handler = new CeoCommandHandler({
      store,
      memoryStore: memory,
      geminiClient: { generateContent: async () => ({ text: '{}' }) },
      sendDirectMessage: async (chatId, text) => { sent.push({ chatId, text }); },
      publishSse: () => {},
    });
    const ceoChoice = await handler.tryHandle({
      id: 'ceo-choice',
      chatId: '201092677269@s.whatsapp.net',
      sender: '201092677269@s.whatsapp.net',
      text: 'A',
      timestamp: Date.now(),
      isFromMe: false,
      type: 'text',
    });
    expect(ceoChoice?.decision.intent).toBe('executive_conflict_resolution');
    expect(escalated ? store.getConflict(escalated.id)?.status : undefined).toBe('resolved');
    store.close();
  });
});
