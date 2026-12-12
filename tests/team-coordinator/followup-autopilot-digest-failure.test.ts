import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { CeoExecutiveSettingsStore } from '../../src/agent/team-coordinator/executive/ceo-settings';
import { FollowUpAutopilot, MAX_DIGEST_ATTEMPTS_PER_SLOT } from '../../src/agent/team-coordinator/executive/followup-autopilot';

// WA-AUDIT-02 (#242): a failed daily digest send must never reject tick() or end the process.
const CEO_PHONE = '201000000009';
const CEO_CHAT = `${CEO_PHONE}@s.whatsapp.net`;
const DIGEST_SLOT = '10:00';
// Local clock, matching formatLocalSlot (timezone handling is tracked separately in #244).
const insideDigestWindow = new Date(2026, 11, 6, 10, 5, 0).getTime();

const stores: CeoExecutiveSettingsStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

function makeStore(): CeoExecutiveSettingsStore {
  const store = new CeoExecutiveSettingsStore(':memory:');
  stores.push(store);
  store.updateSettings({ ceoPhone: CEO_PHONE, digestTimes: [DIGEST_SLOT], autoFollowUpEnabled: false });
  store.upsertFollowUpThread({ chatId: '201000000001@s.whatsapp.net', taskSummary: 'Campaign B copy', ceoChatId: CEO_CHAT }, insideDigestWindow - 60_000);
  return store;
}

function makeAutopilot(store: CeoExecutiveSettingsStore, send: (chatId: string, text: string) => Promise<void>) {
  const events: Array<{ event: string; data: unknown }> = [];
  const autopilot = new FollowUpAutopilot({
    store,
    memoryStore: { saveDraft: () => {}, getDraftOutcome: () => 'waiting' as const },
    sendDirectMessage: send,
    publishSse: (event, data) => { events.push({ event, data }); },
    now: () => insideDigestWindow,
  });
  return { autopilot, events };
}

describe('FollowUpAutopilot digest failure handling (WA-AUDIT-02, #242)', () => {
  it('resolves tick, keeps lastDigestSlot unset and reports the failure when the digest send throws', async () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const store = makeStore();
      const { autopilot, events } = makeAutopilot(store, async () => { throw new Error('Delivery state: failed'); });

      const result = await autopilot.tick();

      expect(result.digestSent).toBe(false);
      expect(store.getSettings().lastDigestSlot ?? null).toBeNull();
      expect(events).toContainEqual({
        event: 'message_delivery_failed',
        data: { chatId: CEO_CHAT, reason: 'executive_digest_failed', slot: `2026-12-06-${DIGEST_SLOT}`, attempt: 1, maxAttempts: MAX_DIGEST_ATTEMPTS_PER_SLOT },
      });
      expect(warn.mock.calls.some(([line]) => typeof line === 'string' && line.includes('executive_digest_failed'))).toBe(true);
    } finally {
      warn.mockRestore();
    }
  });

  it('retries on a later tick in the same window and records the slot once the send succeeds', async () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const store = makeStore();
      let fail = true;
      const sent: string[] = [];
      const { autopilot } = makeAutopilot(store, async (chatId) => {
        if (fail) throw new Error('socket reconnecting');
        sent.push(chatId);
      });

      expect((await autopilot.tick()).digestSent).toBe(false);
      fail = false;
      expect((await autopilot.tick()).digestSent).toBe(true);
      expect(sent).toEqual([CEO_CHAT]);
      expect(store.getSettings().lastDigestSlot).toBe(`2026-12-06-${DIGEST_SLOT}`);
    } finally {
      warn.mockRestore();
    }
  });

  it('stops retrying a slot after the attempt cap', async () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const store = makeStore();
      let attempts = 0;
      const { autopilot } = makeAutopilot(store, async () => { attempts++; throw new Error('offline'); });

      for (let i = 0; i < MAX_DIGEST_ATTEMPTS_PER_SLOT + 2; i++) await autopilot.tick();

      expect(attempts).toBe(MAX_DIGEST_ATTEMPTS_PER_SLOT);
    } finally {
      warn.mockRestore();
    }
  });

  it('start() never leaves a rejected tick unhandled', async () => {
    const error = spyOn(console, 'error').mockImplementation(() => {});
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
    process.on('unhandledRejection', onUnhandled);
    const store = makeStore();
    const { autopilot } = makeAutopilot(store, async () => {});
    autopilot.tick = () => Promise.reject(new Error('store unavailable'));
    try {
      autopilot.start(5);
      await Bun.sleep(40);
      autopilot.stop();
      await Bun.sleep(5);
      expect(unhandled).toEqual([]);
      expect(error.mock.calls.some(([line]) => typeof line === 'string' && line.includes('executive_autopilot_tick_failed'))).toBe(true);
    } finally {
      autopilot.stop();
      process.off('unhandledRejection', onUnhandled);
      error.mockRestore();
    }
  });
});
