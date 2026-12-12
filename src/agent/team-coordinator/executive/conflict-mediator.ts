import type { GeminiClient } from '../../../ai/gemini-client';
import type { MemoryStore } from '../../../domain/memory-store';
import { isRecord } from '../../../domain/sqlite-values';
import type { CeoExecutiveSettingsStore, CeoFollowUpThread, TeamConflict } from './ceo-settings';
import { describeErrorDetail, logEvent } from '../../../observability/safe-log';
import { revealsPrivateChat, saveExecutiveDraft, type ExecutiveDraftDeps } from './executive-drafts';

export interface ConflictMediatorDeps extends ExecutiveDraftDeps {
  store: CeoExecutiveSettingsStore;
  memoryStore: Pick<MemoryStore, 'getMessages' | 'saveDraft' | 'getDraft'>;
  geminiClient: Pick<GeminiClient, 'generateContent'>;
  /** #254: logicalId names the message, so a retry of the same mediation is not sent twice. */
  sendDirectMessage: (chatId: string, text: string, logicalId: string) => Promise<void>;
}

interface MediationAnalysis {
  outcome: 'auto_resolved' | 'escalate_to_ceo';
  summary: string;
  messageToEmployee?: string;
  optionA?: string;
  optionB?: string;
}

function parseAnalysis(raw: string): MediationAnalysis | null {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced?.[1]?.trim() ?? trimmed;
  try {
    const parsed: unknown = JSON.parse(candidate);
    if (!isRecord(parsed) || typeof parsed.summary !== 'string') return null;
    const outcome = parsed.outcome === 'auto_resolved' ? 'auto_resolved' : 'escalate_to_ceo';
    return {
      outcome,
      summary: parsed.summary,
      messageToEmployee: typeof parsed.messageToEmployee === 'string' ? parsed.messageToEmployee : undefined,
      optionA: typeof parsed.optionA === 'string' ? parsed.optionA : undefined,
      optionB: typeof parsed.optionB === 'string' ? parsed.optionB : undefined,
    };
  } catch {
    return null;
  }
}

export class ConflictMediator {
  constructor(private readonly deps: ConflictMediatorDeps) {}

  async mediate(input: {
    thread: CeoFollowUpThread;
    employeeMessageText: string;
    peerNameOrRole: string;
    /** The employee message that started this mediation; names the messages it sends. */
    sourceMessageId: string;
  }): Promise<TeamConflict | null> {
    const logicalBase = `${input.thread.chatId}:${input.sourceMessageId}`;
    const peer = this.deps.store.resolveRosterMember(input.peerNameOrRole);
    const peerMsgs = peer ? this.deps.memoryStore.getMessages(peer.chatId, 12) : [];
    const peerThread = peer ? this.deps.store.getFollowUpThread(peer.chatId) : undefined;

    const peerHistory = peerMsgs.length === 0
      ? 'No recorded messages from peer.'
      : peerMsgs.map((m) => `- [${m.isFromMe ? 'Assistant' : peer?.name ?? 'Peer'}] ${m.text}`).join('\n');

    const prompt = [
      'You are an agency cross-team conflict mediator.',
      'Employee A claims they are waiting on Peer B. Check Peer B\'s recent messages below.',
      '- If Peer B already delivered/sent the deliverable/link/answer in their chat, set outcome="auto_resolved" and write a polite, factual messageToEmployee saying Peer B reports it was sent. You may include a link Peer B shared for this task, but never quote or repeat Peer B\'s words: their chat is private.',
      '- If Peer B has NOT delivered it or there is a genuine deadlock/priority clash, set outcome="escalate_to_ceo", summarize neutrally in 1 sentence, and propose two concrete short options: optionA and optionB.',
      'Return ONLY valid JSON: { "outcome": "auto_resolved"|"escalate_to_ceo", "summary": "...", "messageToEmployee"?: "...", "optionA"?: "...", "optionB"?: "..." }.',
      '',
      `Employee A (${input.thread.employeeName ?? input.thread.chatId}) task: ${input.thread.taskSummary}`,
      `Employee A message: ${input.employeeMessageText}`,
      `Peer B (${peer ? `${peer.name} / ${peer.role}` : input.peerNameOrRole}) thread status: ${peerThread?.state ?? 'none'}`,
      'Peer B recent messages:',
      peerHistory,
    ].join('\n');

    let analysis: MediationAnalysis | null = null;
    try {
      const res = await this.deps.geminiClient.generateContent([{ role: 'user', parts: [{ text: prompt }] }], { temperature: 0.1 });
      analysis = parseAnalysis(res.text);
    } catch {
      analysis = null;
    }

    if (!analysis) {
      analysis = {
        outcome: 'escalate_to_ceo',
        summary: `${input.thread.employeeName ?? input.thread.chatId} منتظر تسليم من ${peer?.name ?? input.peerNameOrRole}`,
        optionA: `متابعة عاجلة مع ${peer?.name ?? input.peerNameOrRole}`,
        optionB: 'إعادة إسناد المهمة لعضو آخر',
      };
    }

    const messageToEmployee = analysis.outcome === 'auto_resolved' ? analysis.messageToEmployee?.trim() : undefined;
    if (messageToEmployee) {
      // The CEO approves it first in approval mode, or when it repeats Peer B's private words.
      const needsApproval = this.deps.store.getSettings().executionMode === 'approval' || revealsPrivateChat(messageToEmployee, peerMsgs);
      const draftId = `conflict_auto:${logicalBase}`;
      if (!needsApproval) {
        await this.deps.sendDirectMessage(input.thread.chatId, messageToEmployee, draftId).catch((err) => {
          logEvent('warn', 'executive_conflict_notify_failed', { error: describeErrorDetail(err) });
        });
      } else if (!this.deps.memoryStore.getDraft(draftId)) {
        // A repeated run of the same mediation never reopens a draft the CEO already handled.
        saveExecutiveDraft(this.deps, {
          id: draftId,
          chatId: input.thread.chatId,
          incomingMessageId: input.sourceMessageId,
          incomingText: input.employeeMessageText,
          proposedReply: messageToEmployee,
          reasoning: `وساطة بين الفريق: ${analysis.summary}`,
          confidence: 0.9,
          createdAt: Date.now(),
        });
      }
      return this.deps.store.createConflict({
        threadChatId: input.thread.chatId,
        peerChatId: peer?.chatId ?? null,
        summary: analysis.summary,
        status: 'auto_resolved',
        resolution: needsApproval ? `(draft for the CEO) ${messageToEmployee}` : messageToEmployee,
      });
    }

    const optionA = analysis.optionA?.trim() || `التصعيد والمتابعة العاجلة مع ${peer?.name ?? input.peerNameOrRole}`;
    const optionB = analysis.optionB?.trim() || 'إعادة إسناد المهمة أو تعديل الأولوية';
    const conflict = this.deps.store.createConflict({
      threadChatId: input.thread.chatId,
      peerChatId: peer?.chatId ?? null,
      summary: analysis.summary,
      status: 'escalated_to_ceo',
      options: [
        { key: 'A', label: optionA },
        { key: 'B', label: optionB },
      ],
    });

    const ceoNotice = [
      `⚖️ تعارض/توقف بين الفريق (${conflict.id}):`,
      analysis.summary,
      `A) ${optionA}`,
      `B) ${optionB}`,
      'رد بـ A أو B لتنفيذ القرار فوراً.',
    ].join('\n');
    await this.deps.sendDirectMessage(input.thread.ceoChatId, ceoNotice, `conflict_ceo:${logicalBase}`).catch((err) => {
      logEvent('warn', 'executive_conflict_escalation_failed', { error: describeErrorDetail(err) });
    });
    return conflict;
  }
}
