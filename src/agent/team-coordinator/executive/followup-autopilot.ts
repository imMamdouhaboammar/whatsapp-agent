import type { MemoryStore } from '../../../domain/memory-store';
import type { AgentDraft } from '../../../domain/types';
import type { SSEEventType } from '../../../server/sse';
import { describeError, describeErrorDetail, logEvent } from '../../../observability/safe-log';
import type { CeoExecutiveSettingsStore, CeoFollowUpThread } from './ceo-settings';

export interface FollowUpAutopilotDeps {
  store: CeoExecutiveSettingsStore;
  memoryStore: Pick<MemoryStore, 'saveDraft'>;
  sendDirectMessage: (chatId: string, text: string) => Promise<void>;
  publishSse: (event: SSEEventType, data: unknown) => void;
  now?: () => number;
}

/** A failed digest is retried on later ticks inside its window, at most this many sends per slot. */
export const MAX_DIGEST_ATTEMPTS_PER_SLOT = 3;
/** A nudge that could not be delivered is retried after this delay without counting as a nudge. */
export const NUDGE_RETRY_BACKOFF_MINUTES = 15;

function isInsideQuietHours(hour: number, quietStart: number, quietEnd: number): boolean {
  if (quietStart === quietEnd) return false;
  if (quietStart < quietEnd) {
    return hour >= quietStart && hour < quietEnd;
  }
  return hour >= quietStart || hour < quietEnd;
}

function isInsideWorkingHours(hour: number, workStart: number, workEnd: number): boolean {
  if (workStart === workEnd) return true;
  if (workStart < workEnd) return hour >= workStart && hour < workEnd;
  return hour >= workStart || hour < workEnd;
}

function buildNudgeMessage(thread: CeoFollowUpThread, nextNudgeNumber: number): string {
  const name = thread.employeeName || 'يا بطل';
  if (nextNudgeNumber === 1) {
    return `أهلاً ${name}، طمني وصلت لإيه في "${thread.taskSummary}"؟`;
  }
  if (nextNudgeNumber === 2) {
    return `مساء الخير ${name}، محتاجين تحديث سريع على "${thread.taskSummary}" عشان ميعاد التسليم — فيه حاجة معطلاك؟`;
  }
  return `تنبيه أخير ${name}: لو مفيش تحديث على "${thread.taskSummary}" خلال الساعة الجاية، هضطر أرفع الحالة للـ CEO عشان نرتب بديل.`;
}

function formatLocalSlot(nowMs: number): { dateKey: string; hhmm: string; hour: number; minute: number } {
  const d = new Date(nowMs);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hour = d.getHours();
  const minute = d.getMinutes();
  const hhmm = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
  return { dateKey: `${y}-${m}-${day}`, hhmm, hour, minute };
}

export class FollowUpAutopilot {
  private timer: ReturnType<typeof setInterval> | null = null;
  private isTicking = false;
  private readonly now: () => number;
  private digestAttempts: { slot: string; count: number } | null = null;

  constructor(private readonly deps: FollowUpAutopilotDeps) {
    this.now = deps.now ?? Date.now;
  }

  start(intervalMs = 5 * 60_000): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      // WA-AUDIT-02: a rejected tick must never become an unhandled rejection that ends the process.
      this.tick().catch((err: unknown) => {
        logEvent('error', 'executive_autopilot_tick_failed', { error: describeErrorDetail(err) });
      });
    }, intervalMs);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async tick(): Promise<{ nudged: number; escalated: number; digestSent: boolean }> {
    if (this.isTicking) return { nudged: 0, escalated: 0, digestSent: false };
    this.isTicking = true;
    try {
      const nowMs = this.now();
      const settings = this.deps.store.getSettings();
      let nudged = 0;
      let escalated = 0;

      if (settings.autoFollowUpEnabled) {
        const { hour } = formatLocalSlot(nowMs);
        if (!isInsideQuietHours(hour, settings.quietStartHour, settings.quietEndHour)) {
          const threads = this.deps.store.listFollowUpThreads(50);
          for (const thread of threads) {
            if (thread.status !== 'active') continue;
            if (thread.state === 'sick_snoozed' || thread.state === 'escalated' || thread.state === 'completed') continue;
            if (thread.snoozedUntil && nowMs < thread.snoozedUntil) continue;

            const rosterMember = this.deps.store.getRosterMemberByChatId(thread.chatId);
            if (rosterMember && !isInsideWorkingHours(hour, rosterMember.workStartHour, rosterMember.workEndHour)) {
              continue;
            }

            const etaDue = thread.state === 'eta_committed' && thread.etaAt !== null && nowMs >= thread.etaAt + 30 * 60_000;
            const nudgeDue = thread.nextNudgeAt !== null && nowMs >= thread.nextNudgeAt;
            if (!etaDue && !nudgeDue) continue;

            const intervals = settings.nudgeIntervalsMinutes;
            if (thread.nudgeCount >= intervals.length) {
              this.deps.store.updateFollowUpThreadState(thread.chatId, {
                state: 'escalated',
                nextNudgeAt: null,
              }, nowMs);
              const label = thread.employeeName ? `${thread.employeeName} (+${thread.chatId.replace(/@.*/, '')})` : thread.chatId;
              await this.deps.sendDirectMessage(
                thread.ceoChatId,
                `🚨 تصعيد متابعة: ${label} ماردش بعد ${thread.nudgeCount} محاولات بخصوص "${thread.taskSummary}".`
              ).catch((err) => console.warn('[FollowUpAutopilot] Escalation notify failed:', err));
              escalated++;
              continue;
            }

            const nextNudgeNumber = thread.nudgeCount + 1;
            const nudgeText = buildNudgeMessage(thread, nextNudgeNumber);
            const nextIntervalMin = intervals[nextNudgeNumber] ?? intervals[intervals.length - 1] ?? 180;

            if (settings.executionMode === 'approval') {
              const draft: AgentDraft = {
                id: `autopilot_nudge_${crypto.randomUUID()}`,
                chatId: thread.chatId,
                incomingMessageId: `autopilot_${nowMs}`,
                incomingText: `[متابعة تلقائية #${nextNudgeNumber}]: ${thread.taskSummary}`,
                proposedReply: nudgeText,
                reasoning: `متابعة تلقائية مجدولة (#${nextNudgeNumber}) لـ ${thread.employeeName ?? thread.chatId}`,
                confidence: 0.95,
                createdAt: nowMs,
                status: 'pending',
              };
              this.deps.memoryStore.saveDraft(draft);
              this.deps.publishSse('new_draft', draft);
            } else {
              try {
                await this.deps.sendDirectMessage(thread.chatId, nudgeText);
              } catch (err: unknown) {
                // WA-AUDIT-03: an undelivered nudge keeps the thread due and never counts toward escalation.
                const failures = thread.deliveryFailureCount + 1;
                const lastDeliveryError = describeError(err);
                this.deps.store.updateFollowUpThreadState(thread.chatId, {
                  deliveryFailureCount: failures,
                  lastDeliveryError,
                  nextNudgeAt: nowMs + NUDGE_RETRY_BACKOFF_MINUTES * 60_000,
                }, nowMs);
                logEvent('warn', 'executive_nudge_failed', { nudge: nextNudgeNumber, failures, error: lastDeliveryError });
                this.deps.publishSse('message_delivery_failed', {
                  chatId: thread.chatId, reason: 'executive_nudge_failed', nudge: nextNudgeNumber, failures,
                });
                this.deps.publishSse('chat_updated', { chatId: thread.chatId });
                continue;
              }
            }

            this.deps.store.updateFollowUpThreadState(thread.chatId, {
              nudgeCount: nextNudgeNumber,
              nextNudgeAt: nowMs + nextIntervalMin * 60_000,
              etaAt: null,
              deliveryFailureCount: 0,
              lastDeliveryError: null,
            }, nowMs);
            this.deps.publishSse('chat_updated', { chatId: thread.chatId });
            nudged++;
          }
        }
      }

      const digestSent = await this.maybeSendDailyDigest(nowMs);
      return { nudged, escalated, digestSent };
    } finally {
      this.isTicking = false;
    }
  }

  private async maybeSendDailyDigest(nowMs: number): Promise<boolean> {
    const settings = this.deps.store.getSettings();
    if (!settings.ceoPhone || settings.digestTimes.length === 0) return false;
    const { dateKey, hour, minute } = formatLocalSlot(nowMs);
    const nowMinutes = hour * 60 + minute;

    let matchedSlot: string | null = null;
    for (const timeStr of settings.digestTimes) {
      const [hhStr, mmStr] = timeStr.split(':');
      const targetMinutes = Number(hhStr) * 60 + Number(mmStr);
      if (nowMinutes >= targetMinutes && nowMinutes < targetMinutes + 15) {
        matchedSlot = `${dateKey}-${timeStr}`;
        break;
      }
    }
    if (!matchedSlot || settings.lastDigestSlot === matchedSlot) return false;

    const threads = this.deps.store.listFollowUpThreads(50);
    const conflicts = this.deps.store.listConflicts(20).filter((c) => c.status === 'escalated_to_ceo' || c.status === 'open');
    if (threads.length === 0 && conflicts.length === 0) {
      this.deps.store.updateSettings({ lastDigestSlot: matchedSlot }, nowMs);
      return false;
    }

    const done: string[] = [];
    const blocked: string[] = [];
    const waiting: string[] = [];

    for (const t of threads) {
      const label = t.employeeName || t.chatId.replace(/@.*/, '');
      if (t.status === 'completed' || t.state === 'done' as string) {
        done.push(`• ${label}: ${t.taskSummary}`);
      } else if (t.state === 'blocked' || t.state === 'sick_snoozed' || t.state === 'escalated') {
        blocked.push(`• ${label} (${t.state}): ${t.taskSummary}${t.blockerReason ? ` — ${t.blockerReason}` : ''}`);
      } else {
        waiting.push(`• ${label}: ${t.taskSummary}`);
      }
    }
    for (const c of conflicts) {
      blocked.push(`• ⚖️ تعارض (${c.id}): ${c.summary}`);
    }

    const digestText = [
      `📊 ملخص المتابعة اليومي (${matchedSlot.slice(11)}):`,
      '',
      `✅ تم إنجازه (${done.length}):`,
      done.length ? done.slice(0, 5).join('\n') : '• لا يوجد',
      '',
      `⚠️ متأخر / محتاج قرارك (${blocked.length}):`,
      blocked.length ? blocked.slice(0, 5).join('\n') : '• لا يوجد',
      '',
      `⏳ في الانتظار (${waiting.length}):`,
      waiting.length ? waiting.slice(0, 5).join('\n') : '• لا يوجد',
    ].join('\n');

    const attempts = this.digestAttempts?.slot === matchedSlot ? this.digestAttempts.count : 0;
    if (attempts >= MAX_DIGEST_ATTEMPTS_PER_SLOT) return false;
    this.digestAttempts = { slot: matchedSlot, count: attempts + 1 };

    const ceoChatId = `${settings.ceoPhone}@s.whatsapp.net`;
    try {
      await this.deps.sendDirectMessage(ceoChatId, digestText);
    } catch (err: unknown) {
      // WA-AUDIT-02: leave lastDigestSlot unset so a later tick in the same window retries.
      const attempt = attempts + 1;
      logEvent('warn', 'executive_digest_failed', {
        slot: matchedSlot.slice(11), attempt, maxAttempts: MAX_DIGEST_ATTEMPTS_PER_SLOT, error: describeErrorDetail(err)
      });
      this.deps.publishSse('message_delivery_failed', {
        chatId: ceoChatId, reason: 'executive_digest_failed', slot: matchedSlot, attempt, maxAttempts: MAX_DIGEST_ATTEMPTS_PER_SLOT
      });
      return false;
    }
    this.digestAttempts = null;
    this.deps.store.updateSettings({ lastDigestSlot: matchedSlot }, nowMs);
    return true;
  }
}
