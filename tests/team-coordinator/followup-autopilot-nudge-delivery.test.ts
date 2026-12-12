import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { CeoExecutiveSettingsStore } from '../../src/agent/team-coordinator/executive/ceo-settings';
import { FollowUpAutopilot, NUDGE_RETRY_BACKOFF_MINUTES } from '../../src/agent/team-coordinator/executive/followup-autopilot';

// WA-AUDIT-03 (#243): a nudge that was not delivered must not count as a nudge or lead to escalation.
const EMPLOYEE = '201000000001@s.whatsapp.net';
const CEO_CHAT = '201000000009@s.whatsapp.net';
// Local clock inside working hours, outside quiet hours, and away from any digest slot.
const start = new Date(2026, 11, 7, 12, 0, 0).getTime();

const stores: CeoExecutiveSettingsStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

function setup(send: (chatId: string, text: string) => Promise<void>) {
  const store = new CeoExecutiveSettingsStore(':memory:');
  stores.push(store);
  store.updateSettings({
    executionMode: 'direct', autoFollowUpEnabled: true, quietStartHour: 23, quietEndHour: 7,
    nudgeIntervalsMinutes: [60, 60], digestTimes: [],
  });
  store.upsertFollowUpThread({ chatId: EMPLOYEE, employeeName: 'Sara', taskSummary: 'Campaign B copy', ceoChatId: CEO_CHAT, nextNudgeAt: start - 1000 }, start - 60_000);
  let nowMs = start;
  const events: Array<{ event: string; data: unknown }> = [];
  const autopilot = new FollowUpAutopilot({
    store,
    memoryStore: { saveDraft: () => {}, getDraftOutcome: () => 'waiting' as const },
    sendDirectMessage: send,
    publishSse: (event, data) => { events.push({ event, data }); },
    now: () => nowMs,
  });
  return { store, autopilot, events, advance: (minutes: number) => { nowMs += minutes * 60_000; } };
}

describe('FollowUpAutopilot nudge delivery outcome (WA-AUDIT-03, #243)', () => {
  it('leaves nudgeCount unchanged, records the failure and retries after a backoff', async () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { store, autopilot, events } = setup(async () => { throw new Error('Delivery state: failed'); });

      const result = await autopilot.tick();

      expect(result.nudged).toBe(0);
      const thread = store.getFollowUpThread(EMPLOYEE);
      expect(thread?.nudgeCount).toBe(0);
      expect(thread?.deliveryFailureCount).toBe(1);
      expect(thread?.lastDeliveryError).toBe('Error');
      expect(thread?.nextNudgeAt).toBe(start + NUDGE_RETRY_BACKOFF_MINUTES * 60_000);
      expect(events).toContainEqual({
        event: 'message_delivery_failed',
        data: { chatId: EMPLOYEE, reason: 'executive_nudge_failed', nudge: 1, failures: 1 },
      });
    } finally {
      warn.mockRestore();
    }
  });

  it('never escalates to the CEO when no nudge was delivered', async () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const sent: string[] = [];
      const { store, autopilot, advance } = setup(async (chatId) => {
        sent.push(chatId);
        throw new Error('offline');
      });

      for (let i = 0; i < 6; i++) {
        const result = await autopilot.tick();
        expect(result.escalated).toBe(0);
        advance(NUDGE_RETRY_BACKOFF_MINUTES);
      }

      expect(sent.every((chatId) => chatId === EMPLOYEE)).toBe(true);
      const thread = store.getFollowUpThread(EMPLOYEE);
      expect(thread?.state).not.toBe('escalated');
      expect(thread?.nudgeCount).toBe(0);
      expect(thread?.deliveryFailureCount).toBe(6);
    } finally {
      warn.mockRestore();
    }
  });

  it('counts a delivered nudge and clears the failure state', async () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      let fail = true;
      const { store, autopilot, advance } = setup(async () => { if (fail) throw new Error('offline'); });

      await autopilot.tick();
      fail = false;
      advance(NUDGE_RETRY_BACKOFF_MINUTES);
      const result = await autopilot.tick();

      expect(result.nudged).toBe(1);
      const thread = store.getFollowUpThread(EMPLOYEE);
      expect(thread?.nudgeCount).toBe(1);
      expect(thread?.deliveryFailureCount).toBe(0);
      expect(thread?.lastDeliveryError).toBeNull();
    } finally {
      warn.mockRestore();
    }
  });

  it('escalates only after the configured number of delivered nudges', async () => {
    const sent: string[] = [];
    const { autopilot, advance } = setup(async (chatId) => { sent.push(chatId); });

    expect((await autopilot.tick()).nudged).toBe(1);
    advance(61);
    expect((await autopilot.tick()).nudged).toBe(1);
    advance(61);
    expect((await autopilot.tick()).escalated).toBe(1);
    expect(sent).toEqual([EMPLOYEE, EMPLOYEE, CEO_CHAT]);
  });
});
