import { describe, expect, it } from 'bun:test';
import { Hono } from 'hono';
import { CeoExecutiveSettingsStore, type CeoFollowUpThread } from '../../src/agent/team-coordinator/executive/ceo-settings';
import { ConflictMediator } from '../../src/agent/team-coordinator/executive/conflict-mediator';
import { decideWhen } from '../../src/agent/team-coordinator/executive/mediation-timing';
import { readSchemaVersions } from '../../src/persistence/sqlite/migrations';
import { registerCeoExecutiveSettingsRoutes } from '../../src/server/team-coordinator-executive-routes';

// #295 part 1: before any model call, rules decide whether a "waiting on a colleague" reply needs the
// mediator now, later, or not at all, and the decision is recorded.
const NOW = Date.UTC(2026, 11, 12, 10, 0);
const MINUTE = 60_000;

function peerThread(patch: Partial<CeoFollowUpThread> = {}): CeoFollowUpThread {
  return {
    chatId: 'peer@s.whatsapp.net', taskKey: 'k', employeeName: 'سارة', taskSummary: 'التصميم', ceoChatId: 'ceo@s.whatsapp.net',
    status: 'active', state: 'pending', etaAt: null, nudgeCount: 0, nextNudgeAt: null, snoozedUntil: null, blockerReason: null,
    waitingOnMemberId: null, lastEmployeeReplyAt: null, checkInSentAt: null, missedCommitments: 0, deliveryFailureCount: 0,
    lastDeliveryError: null, createdAt: NOW - 60 * MINUTE, updatedAt: NOW - 60 * MINUTE, ...patch,
  };
}

describe('decideWhen (#295)', () => {
  const base = { now: NOW, waitingSince: NOW, minWaitMinutes: 0, circular: false };

  it('intervenes now when nothing says the colleague is on it', () => {
    expect(decideWhen({ ...base, peerThread: undefined })).toEqual({ kind: 'intervene_now', reason: 'no_peer_commitment' });
    expect(decideWhen({ ...base, peerThread: peerThread() })).toEqual({ kind: 'intervene_now', reason: 'no_peer_commitment' });
  });

  it('waits for a time the colleague committed to that has not passed', () => {
    expect(decideWhen({ ...base, peerThread: peerThread({ state: 'eta_committed', etaAt: NOW + 90 * MINUTE }) }))
      .toEqual({ kind: 'wait', until: NOW + 90 * MINUTE, reason: 'peer_eta' });
  });

  it('intervenes once that time has passed', () => {
    expect(decideWhen({ ...base, peerThread: peerThread({ state: 'eta_committed', etaAt: NOW - MINUTE }) }))
      .toEqual({ kind: 'intervene_now', reason: 'peer_eta_passed' });
  });

  it('waits while the colleague is away (sick or snoozed)', () => {
    expect(decideWhen({ ...base, peerThread: peerThread({ state: 'sick_snoozed', snoozedUntil: NOW + 3 * 60 * MINUTE }) }))
      .toEqual({ kind: 'wait', until: NOW + 3 * 60 * MINUTE, reason: 'peer_away' });
  });

  it('finds no conflict when the colleague\'s own task is done', () => {
    expect(decideWhen({ ...base, peerThread: peerThread({ status: 'completed', state: 'completed' }) }))
      .toEqual({ kind: 'not_a_conflict', reason: 'peer_done' });
  });

  it('waits out the minimum wait the owner set', () => {
    expect(decideWhen({ ...base, waitingSince: NOW - 2 * MINUTE, minWaitMinutes: 10, peerThread: undefined }))
      .toEqual({ kind: 'wait', until: NOW + 8 * MINUTE, reason: 'too_recent' });
  });

  it('waits for the colleague\'s working hours to start', () => {
    // 22:30 with a 9 to 17 day: the next start is 10 h 30 min away.
    expect(decideWhen({ ...base, peerThread: undefined, peerClock: { hour: 22, minute: 30, workStartHour: 9, workEndHour: 17 } }))
      .toEqual({ kind: 'wait', until: NOW + (10 * 60 + 30) * MINUTE, reason: 'peer_off_hours' });
    expect(decideWhen({ ...base, peerThread: undefined, peerClock: { hour: 11, minute: 0, workStartHour: 9, workEndHour: 17 } }))
      .toEqual({ kind: 'intervene_now', reason: 'no_peer_commitment' });
  });

  it('intervenes at once on a circular wait, whatever else holds', () => {
    expect(decideWhen({ ...base, circular: true, minWaitMinutes: 60, peerThread: peerThread({ state: 'eta_committed', etaAt: NOW + 90 * MINUTE }) }))
      .toEqual({ kind: 'intervene_now', reason: 'circular_wait' });
  });
});

describe('ConflictMediator records when it steps in (#295)', () => {
  const EMPLOYEE = '201111104875@s.whatsapp.net';
  const PEER = '201222222222@s.whatsapp.net';
  const CEO = '201092677269@s.whatsapp.net';

  function fixture(peer: (store: CeoExecutiveSettingsStore) => void) {
    const store = new CeoExecutiveSettingsStore(':memory:');
    store.updateSettings({ ceoPhone: '+201092677269', executionMode: 'direct' });
    store.upsertRosterMember({ name: 'قسورة', role: 'Backend', phone: '+201111104875' });
    store.upsertRosterMember({ name: 'سارة', role: 'Design', phone: '+201222222222' });
    const thread = store.upsertFollowUpThread({ chatId: EMPLOYEE, employeeName: 'قسورة', taskSummary: 'تنفيذ اللاندينج', ceoChatId: CEO }, NOW);
    peer(store);
    const sent: Array<{ chatId: string; text: string }> = [];
    let modelCalls = 0;
    const mediator = new ConflictMediator({
      store,
      memoryStore: { getMessages: () => [], saveDraft: () => {}, getDraft: () => undefined },
      geminiClient: { generateContent: async () => {
        modelCalls++;
        return { text: JSON.stringify({ outcome: 'escalate_to_ceo', summary: 'قسورة مستني التصميم', optionA: 'متابعة', optionB: 'إسناد' }) };
      } },
      sendDirectMessage: async (chatId, text) => { sent.push({ chatId, text }); },
      publishSse: () => {},
      now: () => NOW,
    });
    const run = () => mediator.mediate({ thread, employeeMessageText: 'مستني التصميم من سارة', peerNameOrRole: 'سارة', sourceMessageId: 'msg-1' });
    return { store, sent, run, modelCalls: () => modelCalls };
  }

  it('records a wait and sends nothing while the colleague has a time that has not passed', async () => {
    const f = fixture((store) => {
      store.upsertFollowUpThread({ chatId: PEER, employeeName: 'سارة', taskSummary: 'التصميم', ceoChatId: CEO }, NOW);
      store.updateFollowUpThreadState(PEER, { state: 'eta_committed', etaAt: NOW + 90 * MINUTE }, NOW);
    });
    try {
      expect(await f.run()).toBeNull();
      expect(f.sent).toEqual([]);
      expect(f.modelCalls()).toBe(0);
      expect(f.store.listMediationDecisions(EMPLOYEE)).toEqual([expect.objectContaining({
        peerChatId: PEER, sourceMessageId: 'msg-1', decision: 'wait', reason: 'peer_eta', waitUntil: NOW + 90 * MINUTE, conflictId: null,
      })]);
    } finally {
      f.store.close();
    }
  });

  it('records no conflict and sends nothing when the colleague\'s task is done', async () => {
    const f = fixture((store) => {
      store.upsertFollowUpThread({ chatId: PEER, employeeName: 'سارة', taskSummary: 'التصميم', ceoChatId: CEO }, NOW);
      store.updateFollowUpThreadState(PEER, { status: 'completed', state: 'completed' }, NOW);
    });
    try {
      expect(await f.run()).toBeNull();
      expect(f.sent).toEqual([]);
      expect(f.store.listMediationDecisions(EMPLOYEE)).toEqual([expect.objectContaining({ decision: 'not_a_conflict', reason: 'peer_done' })]);
    } finally {
      f.store.close();
    }
  });

  it('steps in at once on a circular wait and ties the decision to the conflict', async () => {
    const f = fixture((store) => {
      store.upsertFollowUpThread({ chatId: PEER, employeeName: 'سارة', taskSummary: 'التصميم', ceoChatId: CEO }, NOW);
      const employee = store.resolveRosterMember('قسورة');
      store.updateFollowUpThreadState(PEER, { state: 'eta_committed', etaAt: NOW + 90 * MINUTE, waitingOnMemberId: employee?.id ?? null }, NOW);
    });
    try {
      const conflict = await f.run();
      expect(conflict?.status).toBe('escalated_to_ceo');
      expect(f.sent.map((message) => message.chatId)).toEqual([CEO]);
      expect(f.store.listMediationDecisions(EMPLOYEE)).toEqual([expect.objectContaining({
        decision: 'intervene_now', reason: 'circular_wait', conflictId: conflict?.id,
      })]);
    } finally {
      f.store.close();
    }
  });

  it('counts the minimum wait from the first time the employee reported this wait', async () => {
    const f = fixture(() => {});
    f.store.updateSettings({ mediationMinWaitMinutes: 30 });
    try {
      expect(await f.run()).toBeNull();
      const [first] = f.store.listMediationDecisions(EMPLOYEE);
      expect(first).toMatchObject({ decision: 'wait', reason: 'too_recent', waitUntil: NOW + 30 * MINUTE });
    } finally {
      f.store.close();
    }
  });
});

describe('executive schema 3 (#295)', () => {
  it('adds the mediation decisions table as migration 3', () => {
    const store = new CeoExecutiveSettingsStore(':memory:');
    try {
      expect(readSchemaVersions(Reflect.get(store, 'db'))).toContainEqual({ store: 'executive', version: 3 });
      expect(store.getSettings().mediationMinWaitMinutes).toBe(0);
    } finally {
      store.close();
    }
  });
});

describe('mediation minimum wait setting (#295)', () => {
  it('saves whole minutes over the API and refuses anything else', async () => {
    const store = new CeoExecutiveSettingsStore(':memory:');
    try {
      const app = new Hono();
      registerCeoExecutiveSettingsRoutes(app, () => true, store);
      const put = (body: unknown) => app.request('/api/team-coordinator/v1/executive/ceo-settings', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      for (const value of [-1, 2.5, 'ten', 24 * 60 + 1]) {
        const bad = await put({ mediationMinWaitMinutes: value });
        expect(bad.status).toBe(400);
        expect(await bad.json()).toEqual({ error: 'invalid_mediation_min_wait' });
      }
      expect(store.getSettings().updatedAt).toBe(0);
      const ok = await put({ mediationMinWaitMinutes: 45 });
      expect(ok.status).toBe(200);
      expect(await ok.json()).toMatchObject({ mediationMinWaitMinutes: 45 });
    } finally {
      store.close();
    }
  });
});
