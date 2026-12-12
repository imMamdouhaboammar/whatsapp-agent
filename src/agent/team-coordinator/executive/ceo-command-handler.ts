import type { GeminiClient } from '../../../ai/gemini-client';
import type { ModeratorAgent } from '../../../ai/moderator-agent';
import type { MemoryStore } from '../../../domain/memory-store';
import type { AgentDraft, ChatMessage } from '../../../domain/types';
import type { SSEEventType } from '../../../server/sse';
import { isRecord } from '../../../domain/sqlite-values';
import { normalizePhoneDigits, type CeoExecutiveSettingsStore, type FollowUpThreadState } from './ceo-settings';
import { classifyEmployeeReply } from './reply-classifier';
import type { ConflictMediator } from './conflict-mediator';
import { describeErrorDetail, logEvent } from '../../../observability/safe-log';

export interface CeoCommandHandlerDeps {
  store: CeoExecutiveSettingsStore;
  memoryStore: Pick<MemoryStore, 'getMessages' | 'saveDraft' | 'getDossier' | 'saveDossier' | 'getChat' | 'saveChat'>;
  geminiClient: Pick<GeminiClient, 'generateContent'>;
  /** #254: logicalId names the message, so a retry of the same reply is not sent twice. */
  sendDirectMessage: (chatId: string, text: string, logicalId: string) => Promise<void>;
  sendDirectVoiceMessage?: (chatId: string, text: string, logicalId: string) => Promise<void>;
  publishSse: (event: SSEEventType, data: unknown) => void;
  conflictMediator?: Pick<ConflictMediator, 'mediate'>;
}

interface ParsedCeoCommand {
  isExecutiveCommand: boolean;
  isStatusInquiry?: boolean;
  statusAnswer?: string;
  targetPhone?: string;
  employeeName?: string;
  messageToSend?: string;
  taskSummary?: string;
  sendAsVoiceNote?: boolean;
}

type DecisionResult = Awaited<ReturnType<ModeratorAgent['processInboundMessage']>>;

function buildReplyDecision(replyText: string, intent = 'executive_command'): DecisionResult {
  return {
    decision: {
      action: 'reply',
      intent,
      replyText,
      reasoning: 'Verified CEO executive command handler',
      confidence: 1,
      simulatedDelayMs: 0,
      sendAsVoiceNote: false,
    },
    shouldSendImmediately: true,
  };
}

function parseJsonResponse(raw: string): ParsedCeoCommand | null {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced?.[1]?.trim() ?? trimmed;
  try {
    const parsed: unknown = JSON.parse(candidate);
    if (!isRecord(parsed)) return null;
    if (typeof parsed.isExecutiveCommand !== 'boolean') return null;
    return {
      isExecutiveCommand: parsed.isExecutiveCommand,
      isStatusInquiry: typeof parsed.isStatusInquiry === 'boolean' ? parsed.isStatusInquiry : undefined,
      statusAnswer: typeof parsed.statusAnswer === 'string' ? parsed.statusAnswer : undefined,
      targetPhone: typeof parsed.targetPhone === 'string' ? parsed.targetPhone : undefined,
      employeeName: typeof parsed.employeeName === 'string' ? parsed.employeeName : undefined,
      messageToSend: typeof parsed.messageToSend === 'string' ? parsed.messageToSend : undefined,
      taskSummary: typeof parsed.taskSummary === 'string' ? parsed.taskSummary : undefined,
      sendAsVoiceNote: typeof parsed.sendAsVoiceNote === 'boolean' ? parsed.sendAsVoiceNote : undefined,
    };
  } catch {
    return null;
  }
}

function mapDecisionChoice(text: string): 'A' | 'B' | null {
  const cleaned = text.trim().toUpperCase();
  if (cleaned === 'A' || cleaned === 'أ' || cleaned === 'OPTION A') return 'A';
  if (cleaned === 'B' || cleaned === 'ب' || cleaned === 'OPTION B') return 'B';
  return null;
}

export class CeoCommandHandler {
  constructor(private readonly deps: CeoCommandHandlerDeps) {}

  async tryHandle(message: ChatMessage): Promise<DecisionResult | null> {
    if (message.isFromMe || (message.type !== 'text' && message.type !== 'audio') || !message.text.trim()) return null;
    if (!this.deps.store.isVerifiedCeoSender(message.sender)) {
      await this.handleEmployeeReply(message);
      return null;
    }

    const choice = mapDecisionChoice(message.text);
    if (choice) {
      const openConflict = this.deps.store.listConflicts(10).find((c) => c.status === 'escalated_to_ceo');
      if (openConflict) {
        const chosen = openConflict.options.find((o) => o.key === choice);
        const resolutionText = chosen?.label ?? `Option ${choice}`;
        this.deps.store.resolveConflict(openConflict.id, 'resolved', resolutionText);
        await this.deps.sendDirectMessage(
          openConflict.threadChatId,
          `📌 تحديث قرار من الـ CEO بخصوص "${openConflict.summary}":\n${resolutionText}`,
          `conflict_decision:${openConflict.id}`
        ).catch((err: unknown) => logEvent('warn', 'executive_conflict_notify_failed', { error: describeErrorDetail(err) }));
        return buildReplyDecision(`✅ تم تنفيذ قرار (${choice}) وإبلاغ الفريق:\n"${resolutionText}"`, 'executive_conflict_resolution');
      }
    }

    const recent = this.deps.memoryStore.getMessages(message.chatId, 6);
    const contextLines = recent
      .map((m) => `${m.isFromMe ? 'Assistant' : 'CEO'}: ${m.text}`)
      .join('\n');

    const roster = this.deps.store.listRoster(true);
    const rosterContext = roster.length === 0
      ? 'None'
      : roster.map((m) => `- ${m.name} (${m.role}): ${m.phone}${m.aliases.length ? ` [aliases: ${m.aliases.join(', ')}]` : ''}`).join('\n');

    const followUpThreads = this.deps.store.listFollowUpThreads(10);
    const followUpContext = followUpThreads.length === 0
      ? 'None'
      : followUpThreads.map((t) => {
          const phone = t.chatId.replace(/@.*/, '');
          const label = t.employeeName ? `${t.employeeName} (+${phone})` : `+${phone}`;
          const msgs = this.deps.memoryStore.getMessages(t.chatId, 8);
          const employeeReplies = msgs.filter((m) => !m.isFromMe && m.timestamp >= t.createdAt);
          const msgLines = msgs.length === 0
            ? '  (no messages recorded)'
            : msgs.map((m) => `  - [${m.isFromMe ? 'Assistant' : label}] ${m.text}`).join('\n');
          return [
            `- Employee: ${label} | State: ${t.state} | Status: ${t.status} | Task: ${t.taskSummary} | Has inbound reply since follow-up started: ${employeeReplies.length > 0 ? 'YES' : 'NO'}`,
            msgLines,
          ].join('\n');
        }).join('\n');

    const prompt = [
      'You are the executive assistant router for the verified CEO.',
      'Determine whether the CEO\'s latest message (text or transcribed voice note) is:',
      '1) An instruction to send a message or follow up with a team member / another WhatsApp number:',
      '   - isExecutiveCommand: true, isStatusInquiry: false',
      '   - targetPhone: phone number digits (resolve from Team Roster below if CEO only gave a name or role!)',
      '   - employeeName: person\'s name if mentioned or matched in Team Roster',
      '   - messageToSend: natural, polite, ready-to-send WhatsApp message in the same language/tone the CEO wants (addressed to the employee, NOT to the CEO)',
      '   - taskSummary: short 1-sentence summary of the task/follow-up goal',
      '   - sendAsVoiceNote: true if the CEO requested a voice note / فويس نوت / رسالة صوتية / بصوت, otherwise false',
      '2) A question/inquiry about whether a tracked employee replied or what their status is:',
      '   - isExecutiveCommand: false, isStatusInquiry: true',
      '   - statusAnswer: accurate, concise reply in the CEO\'s language grounded STRICTLY in the Active follow-up threads & messages below (quote or summarize their actual reply if present; never say they did not reply if an inbound reply is shown).',
      '3) Neither (general chat, greeting, unrelated question):',
      '   - return {"isExecutiveCommand": false, "isStatusInquiry": false}.',
      'Return ONLY valid JSON.',
      '',
      'Team Roster:',
      rosterContext,
      '',
      'Active follow-up threads & employee chat messages:',
      followUpContext,
      '',
      'Recent CEO conversation:',
      contextLines,
      '',
      `Latest CEO message: ${message.text}`,
    ].join('\n');

    let parsed: ParsedCeoCommand | null = null;
    try {
      const response = await this.deps.geminiClient.generateContent(
        [{ role: 'user', parts: [{ text: prompt }] }],
        { temperature: 0.1 }
      );
      parsed = parseJsonResponse(response.text);
    } catch {
      return null;
    }

    if (!parsed) return null;
    if (!parsed.isExecutiveCommand) {
      if (parsed.isStatusInquiry && parsed.statusAnswer?.trim()) {
        return buildReplyDecision(parsed.statusAnswer.trim(), 'executive_status_inquiry');
      }
      return null;
    }

    let digits = normalizePhoneDigits(parsed.targetPhone);
    let resolvedName = parsed.employeeName;
    if (!digits && parsed.employeeName) {
      const rosterMatch = this.deps.store.resolveRosterMember(parsed.employeeName);
      if (rosterMatch) {
        digits = normalizePhoneDigits(rosterMatch.phone);
        resolvedName = rosterMatch.name;
      }
    }
    if (!digits) {
      return buildReplyDecision(
        'تمام، ابعتلي رقم الواتساب بتاع الموظف (مثلاً +201111104875) أو ضيفه في دليل الفريق عشان أقدر أتابع معاه.'
      );
    }

    const messageToSend = parsed.messageToSend?.trim();
    if (!messageToSend) {
      return buildReplyDecision(
        `تمام، معاك رقم +${digits}. تحب أقوله إيه بالظبط؟`
      );
    }

    const targetChatId = `${digits}@s.whatsapp.net`;
    const employeeLabel = resolvedName ? `${resolvedName} (+${digits})` : `+${digits}`;
    const taskSummary = parsed.taskSummary?.trim() || message.text.slice(0, 160);
    const settings = this.deps.store.getSettings();

    const existingChat = this.deps.memoryStore.getChat(targetChatId);
    if (!existingChat) {
      this.deps.memoryStore.saveChat({
        id: targetChatId,
        name: resolvedName || `+${digits}`,
        phoneNumber: `+${digits}`,
        unreadCount: 0,
        lastMessage: '',
        lastTimestamp: Date.now(),
        isGroup: false,
        agentMode: 'autopilot',
      });
    }
    const existingDossier = this.deps.memoryStore.getDossier(targetChatId);
    const updatedNotes = [
      existingDossier?.notes?.trim(),
      `[CEO Follow-up Task]: ${taskSummary}`,
    ].filter(Boolean).join('\n');
    this.deps.memoryStore.saveDossier({
      chatId: targetChatId,
      name: existingDossier?.name || resolvedName || `+${digits}`,
      phone: `+${digits}`,
      stage: existingDossier?.stage || 'lead',
      facts: existingDossier?.facts || [],
      commitments: existingDossier?.commitments || [],
      preferredTone: existingDossier?.preferredTone,
      notes: updatedNotes,
      updatedAt: Date.now(),
    });

    if (settings.executionMode === 'approval') {
      const draft: AgentDraft = {
        id: `ceo_draft_${crypto.randomUUID()}`,
        chatId: targetChatId,
        incomingMessageId: message.id,
        incomingText: `[أمر CEO]: ${message.text}`,
        proposedReply: messageToSend,
        reasoning: `طلب متابعة من الـ CEO إلى ${employeeLabel} (وضع الموافقة)`,
        confidence: 1,
        createdAt: Date.now(),
        status: 'pending',
        sendAsVoiceNote: Boolean(parsed.sendAsVoiceNote),
      };
      this.deps.memoryStore.saveDraft(draft);
      this.deps.publishSse('new_draft', draft);
      this.deps.publishSse('chat_updated', { chatId: targetChatId });

      return buildReplyDecision(
        `📝 جهّزت مسودة ${parsed.sendAsVoiceNote ? 'الفويس نوت' : 'الرسالة'} لـ ${employeeLabel} في وضع الموافقة (Approval Mode):\n\n"${messageToSend}"\n\nتقدر تعتمدها من الداشبورد (أو تحول الوضع لـ Direct عشان أبعت علطول).`
      );
    }

    try {
      const asVoice = Boolean(parsed.sendAsVoiceNote && this.deps.sendDirectVoiceMessage);
      if (asVoice && this.deps.sendDirectVoiceMessage) {
        await this.deps.sendDirectVoiceMessage(targetChatId, messageToSend, `command:${message.chatId}:${message.id}`);
      } else {
        await this.deps.sendDirectMessage(targetChatId, messageToSend, `command:${message.chatId}:${message.id}`);
      }
      this.deps.store.upsertFollowUpThread({
        chatId: targetChatId,
        employeeName: resolvedName ?? null,
        taskSummary,
        ceoChatId: message.chatId,
      });
      this.deps.publishSse('chat_updated', { chatId: targetChatId });
      return buildReplyDecision(
        `${asVoice ? '🎙️ تم إرسال فويس نوت' : '✅ تم إرسال الرسالة'} لـ ${employeeLabel} مباشرة:\n\n"${messageToSend}"\n\nوأنا متابع معاه الردود أول ما يرد.`
      );
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      return buildReplyDecision(
        `⚠️ ماقدرتش أبعت الرسالة لـ ${employeeLabel} دلوقتي: ${reason}`
      );
    }
  }

  private async handleEmployeeReply(message: ChatMessage): Promise<void> {
    const thread = this.deps.store.getFollowUpThread(message.chatId);
    if (!thread || thread.status !== 'active') return;

    const now = Date.now();
    const phone = thread.chatId.replace(/@.*/, '');
    const label = thread.employeeName ? `${thread.employeeName} (+${phone})` : `+${phone}`;
    const rosterNames = this.deps.store.listRoster(true).map((m) => `${m.name} (${m.role})`);
    const classified = await classifyEmployeeReply(this.deps.geminiClient, {
      employeeLabel: label,
      taskSummary: thread.taskSummary,
      messageText: message.text.trim(),
      rosterNames,
    });

    let nextState: FollowUpThreadState = 'replied';
    let nextStatus: 'active' | 'completed' = 'active';
    let etaAt: number | null = null;
    let snoozedUntil: number | null = null;
    let nextNudgeAt: number | null = null;
    let waitingOnMemberId: string | null = null;
    let badge = '📩 رد جديد';

    if (classified.intent === 'done') {
      nextState = 'completed';
      nextStatus = 'completed';
      badge = '✅ تم الإنجاز';
    } else if (classified.intent === 'sick_leave') {
      nextState = 'sick_snoozed';
      snoozedUntil = now + 24 * 60 * 60_000;
      badge = '🤒 إجازة / تعب (تم إيقاف المتابعة 24 ساعة)';
    } else if (classified.intent === 'eta_committed' && classified.etaMinutesFromNow) {
      nextState = 'eta_committed';
      etaAt = now + classified.etaMinutesFromNow * 60_000;
      nextNudgeAt = etaAt + 30 * 60_000;
      badge = `⏱️ التزم بموعد (خلال ${classified.etaMinutesFromNow} دقيقة)`;
    } else if (classified.intent === 'blocked') {
      nextState = 'blocked';
      badge = '⚠️ متوقف (Blocker)';
    } else if (classified.intent === 'waiting_on_peer') {
      nextState = 'blocked';
      const peer = classified.peerNameOrRole ? this.deps.store.resolveRosterMember(classified.peerNameOrRole) : undefined;
      waitingOnMemberId = peer?.id ?? null;
      badge = `🔗 منتظر زميل (${peer?.name ?? classified.peerNameOrRole ?? 'غير محدد'})`;
    }

    const updatedThread = this.deps.store.updateFollowUpThreadState(thread.chatId, {
      status: nextStatus,
      state: nextState,
      etaAt,
      snoozedUntil,
      nextNudgeAt,
      blockerReason: classified.blockerReason,
      waitingOnMemberId,
      lastEmployeeReplyAt: now,
    }, now);

    const notifyText = `${badge} من ${label} بخصوص "${thread.taskSummary}":\n\n"${message.text.trim()}"`;
    try {
      await this.deps.sendDirectMessage(thread.ceoChatId, notifyText, `reply_forward:${message.chatId}:${message.id}`);
      this.deps.publishSse('chat_updated', { chatId: thread.ceoChatId });
    } catch (err) {
      logEvent('warn', 'executive_forward_failed', { error: describeErrorDetail(err) });
    }

    if (classified.intent === 'waiting_on_peer' && classified.peerNameOrRole && this.deps.conflictMediator && updatedThread) {
      await this.deps.conflictMediator.mediate({
        thread: updatedThread,
        employeeMessageText: message.text.trim(),
        peerNameOrRole: classified.peerNameOrRole,
        sourceMessageId: message.id,
      }).catch((err) => {
        logEvent('warn', 'executive_mediation_failed', { error: describeErrorDetail(err) });
      });
    }
  }
}
