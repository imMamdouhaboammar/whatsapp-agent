import { afterEach, describe, expect, it } from 'bun:test';
import { CeoExecutiveSettingsStore } from '../../src/agent/team-coordinator/executive/ceo-settings';
import { FollowUpAutopilot } from '../../src/agent/team-coordinator/executive/followup-autopilot';
import { zonedSlot } from '../../src/domain/zoned-time';

// WA-AUDIT-05 (#244): executive schedules follow the workspace zone, not the server's TZ.
// Instants are written as UTC so the assertions hold whatever TZ the suite runs under.
const EMPLOYEE = '201000000001@s.whatsapp.net';
const CEO_PHONE = '201000000009';

const stores: CeoExecutiveSettingsStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

function setup(nowMs: number, settings: Parameters<CeoExecutiveSettingsStore['updateSettings']>[0]) {
  const store = new CeoExecutiveSettingsStore(':memory:');
  stores.push(store);
  store.updateSettings({ executionMode: 'direct', autoFollowUpEnabled: true, nudgeIntervalsMinutes: [60, 60], ...settings });
  store.upsertFollowUpThread({ chatId: EMPLOYEE, taskSummary: 'Campaign B copy', ceoChatId: `${CEO_PHONE}@s.whatsapp.net`, nextNudgeAt: nowMs - 1000 }, nowMs - 60_000);
  const sent: string[] = [];
  const autopilot = new FollowUpAutopilot({
    store, memoryStore: { saveDraft: () => {}, getDraftOutcome: () => 'waiting' as const }, publishSse: () => {}, now: () => nowMs,
    sendDirectMessage: async (chatId) => { sent.push(chatId); },
  });
  return { store, autopilot, sent };
}

describe('zonedSlot', () => {
  it('reads wall-clock time in the given zone (non-DST and DST dates)', () => {
    // Cairo is UTC+2 in winter and UTC+3 in summer (DST since 2023).
    expect(zonedSlot(Date.UTC(2026, 11, 11, 20, 30), 'Africa/Cairo')).toEqual({ dateKey: '2026-12-11', hhmm: '22:30', hour: 22, minute: 30 });
    expect(zonedSlot(Date.UTC(2026, 6, 11, 20, 30), 'Africa/Cairo')).toEqual({ dateKey: '2026-07-11', hhmm: '23:30', hour: 23, minute: 30 });
    expect(zonedSlot(Date.UTC(2026, 11, 11, 22, 30), 'Asia/Riyadh')).toEqual({ dateKey: '2026-12-12', hhmm: '01:30', hour: 1, minute: 30 });
    expect(zonedSlot(Date.UTC(2026, 11, 11, 0, 0), 'UTC').hhmm).toBe('00:00');
  });
});

describe('FollowUpAutopilot uses the workspace time zone (WA-AUDIT-05, #244)', () => {
  it('skips nudges during Cairo quiet hours even when the UTC hour is outside them', async () => {
    // 20:30 UTC = 22:30 Cairo; quiet hours 21-08.
    const { autopilot, sent } = setup(Date.UTC(2026, 11, 11, 20, 30), { timeZone: 'Africa/Cairo', quietStartHour: 21, quietEndHour: 8, digestTimes: ['10:00'] });
    expect((await autopilot.tick()).nudged).toBe(0);
    expect(sent).toEqual([]);
  });

  it('nudges during Cairo daytime even when the UTC hour is inside quiet hours', async () => {
    // 07:30 UTC = 09:30 Cairo; quiet hours 21-08.
    const { autopilot, sent } = setup(Date.UTC(2026, 11, 11, 7, 30), { timeZone: 'Africa/Cairo', quietStartHour: 21, quietEndHour: 8, digestTimes: ['18:00'] });
    expect((await autopilot.tick()).nudged).toBe(1);
    expect(sent).toEqual([EMPLOYEE]);
  });

  it('sends the digest at Cairo wall time and keys the slot by the Cairo date', async () => {
    // 08:05 UTC = 10:05 Cairo (winter).
    const { store, autopilot } = setup(Date.UTC(2026, 11, 11, 8, 5), { timeZone: 'Africa/Cairo', ceoPhone: CEO_PHONE, digestTimes: ['10:00'], quietStartHour: 23, quietEndHour: 7 });
    expect((await autopilot.tick()).digestSent).toBe(true);
    expect(store.getSettings().lastDigestSlot).toBe('2026-12-11-10:00');
  });

  it('rejects an invalid zone and clears the zone with an empty value', () => {
    const store = new CeoExecutiveSettingsStore(':memory:');
    stores.push(store);
    expect(() => store.updateSettings({ timeZone: 'Mars/Base' })).toThrow(/Invalid time zone/);
    expect(store.updateSettings({ timeZone: 'Asia/Riyadh' }).timeZone).toBe('Asia/Riyadh');
    expect(store.updateSettings({ timeZone: '' }).timeZone).toBeNull();
  });
});
