import { isInsideWorkingHours } from '../../../domain/zoned-time';
import type { CeoFollowUpThread } from './ceo-settings';

/**
 * #295: whether an employee who says they are waiting on a colleague needs the mediator now or later.
 * Rules only, no model call; the mediator records the answer before it does anything else.
 */
export type WhenDecision =
  | { kind: 'intervene_now'; reason: 'circular_wait' | 'peer_done' | 'peer_eta_passed' | 'no_peer_commitment' }
  | { kind: 'wait'; until: number; reason: 'peer_eta' | 'peer_away' | 'peer_off_hours' | 'too_recent' };

export interface WhenContext {
  now: number;
  /** When the minimum wait started counting for this colleague. */
  waitingSince: number;
  /** When the employee's current task started; a colleague's task done before it is not this one. */
  taskStartedAt: number;
  /** The owner's minimum wait before the mediator steps in; 0 steps in at once. */
  minWaitMinutes: number;
  /** The colleague is in turn waiting on this employee. */
  circular: boolean;
  /** The colleague's own follow-up, when the executive assistant follows them up too. */
  peerThread: CeoFollowUpThread | undefined;
  /** The colleague's wall clock in the workspace zone and their working hours, when they are on the roster. */
  peerClock?: { hour: number; minute: number; workStartHour: number; workEndHour: number };
}

export function decideWhen(context: WhenContext): WhenDecision {
  const { now, peerThread } = context;
  // Two people waiting on each other never clears up by itself.
  if (context.circular) return { kind: 'intervene_now', reason: 'circular_wait' };
  // The colleague's own task is done: their messages may show the delivery, which the model checks.
  if (peerThread && peerThread.status === 'completed' && peerThread.updatedAt >= context.taskStartedAt) {
    return { kind: 'intervene_now', reason: 'peer_done' };
  }
  // Only a real absence counts; a snooze the owner put on the colleague's reminders does not.
  if (peerThread && peerThread.state === 'sick_snoozed' && peerThread.snoozedUntil !== null && peerThread.snoozedUntil > now) {
    return { kind: 'wait', until: peerThread.snoozedUntil, reason: 'peer_away' };
  }
  const clock = context.peerClock;
  if (clock && !isInsideWorkingHours(clock.hour, clock.workStartHour, clock.workEndHour)) {
    const minutesToStart = ((clock.workStartHour - clock.hour + 24) % 24) * 60 - clock.minute;
    return { kind: 'wait', until: now + minutesToStart * 60_000, reason: 'peer_off_hours' };
  }
  if (peerThread && peerThread.state === 'eta_committed' && peerThread.etaAt !== null) {
    if (peerThread.etaAt > now) return { kind: 'wait', until: peerThread.etaAt, reason: 'peer_eta' };
    return { kind: 'intervene_now', reason: 'peer_eta_passed' };
  }
  const earliest = context.waitingSince + context.minWaitMinutes * 60_000;
  if (earliest > now) return { kind: 'wait', until: earliest, reason: 'too_recent' };
  return { kind: 'intervene_now', reason: 'no_peer_commitment' };
}
