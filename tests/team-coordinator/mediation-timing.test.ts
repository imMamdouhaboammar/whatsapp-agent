import { describe, expect, it } from 'bun:test';
import { Hono } from 'hono';
import { CeoExecutiveSettingsStore, type CeoFollowUpThread } from '../../src/agent/team-coordinator/executive/ceo-settings';
import { ConflictMediator } from '../../src/agent/team-coordinator/executive/conflict-mediator';
import { CeoCommandHandler } from '../../src/agent/team-coordinator/executive/ceo-command-handler';
import { FollowUpAutopilot } from '../../src/agent/team-coordinator/executive/followup-autopilot';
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

  it('steps in when the colleague\'s own task is done, so their messages can show what they delivered', () => {
    expect(decideWhen({ ...base, minWaitMinutes: 60, peerThread: peerThread({ status: 'completed', state: 'completed' }) }))
      .toEqual({ kind: 'intervene_now', reason: 'peer_done' });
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

  function fixture(peer: (store: CeoExecutiveSettingsStore) => void, now: () => number = () => NOW) {
    const store = new CeoExecutiveSettingsStore(':memory:');
    store.updateSettings({ ceoPhone: '+201092677269', executionMode: 'direct', timeZone: 'UTC' });
    store.upsertRosterMember({ name: 'قسورة', role: 'Backend', phone: '+201111104875' });
    store.upsertRosterMember({ name: 'سارة', role: 'Design', phone: '+201222222222' });
    const thread = store.upsertFollowUpThread({ chatId: EMPLOYEE, employeeName: 'قسورة', taskSummary: 'تنفيذ اللاندينج', ceoChatId: CEO }, NOW);
    peer(store);
    const sent: Array<{ chatId: string; text: string }> = [];
    let modelCalls = 0;
    const mediator = new ConflictMediator({
      store,
      memoryStore: {
        getMessages: (chatId?: string) => chatId === EMPLOYEE
          ? [{ id: 'msg-1', chatId: EMPLOYEE, sender: EMPLOYEE, text: 'مستني التصميم من سارة', timestamp: NOW, isFromMe: false, type: 'text' as const }]
          : [],
        saveDraft: () => {},
        getDraft: () => undefined,
      },
      geminiClient: { generateContent: async () => {
        modelCalls++;
        return { text: JSON.stringify({ outcome: 'escalate_to_ceo', summary: 'قسورة مستني التصميم', optionA: 'متابعة', optionB: 'إسناد' }) };
      } },
      sendDirectMessage: async (chatId, text) => { sent.push({ chatId, text }); },
      publishSse: () => {},
      now,
    });
    const run = () => mediator.mediate({ thread, employeeMessageText: 'مستني التصميم من سارة', peerNameOrRole: 'سارة', sourceMessageId: 'msg-1' });
    return { store, sent, run, mediator, thread, modelCalls: () => modelCalls };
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

  it('asks the model when the colleague\'s task is done, rather than deciding there is no conflict', async () => {
    const f = fixture((store) => {
      store.upsertFollowUpThread({ chatId: PEER, employeeName: 'سارة', taskSummary: 'التصميم', ceoChatId: CEO }, NOW);
      store.updateFollowUpThreadState(PEER, { status: 'completed', state: 'completed' }, NOW);
    });
    try {
      expect(await f.run()).not.toBeNull();
      expect(f.modelCalls()).toBe(1);
      expect(f.store.listMediationDecisions(EMPLOYEE)).toEqual([expect.objectContaining({ decision: 'intervene_now', reason: 'peer_done' })]);
    } finally {
      f.store.close();
    }
  });

  it('steps in once a recorded wait is over, and only once', async () => {
    let clock = NOW;
    const f = fixture((store) => {
      store.upsertFollowUpThread({ chatId: PEER, employeeName: 'سارة', taskSummary: 'التصميم', ceoChatId: CEO }, NOW);
      store.updateFollowUpThreadState(PEER, { state: 'eta_committed', etaAt: NOW + 90 * MINUTE }, NOW);
      store.updateFollowUpThreadState(EMPLOYEE, { state: 'blocked' }, NOW);
    }, () => clock);
    try {
      expect(await f.run()).toBeNull();
      clock = NOW + 60 * MINUTE;
      expect(await f.mediator.resumeDueWaits()).toBe(0);
      clock = NOW + 91 * MINUTE;
      expect(await f.mediator.resumeDueWaits()).toBe(1);
      expect(f.sent.map((message) => message.chatId)).toEqual([CEO]);
      expect(f.store.listMediationDecisions(EMPLOYEE).map((d) => [d.decision, d.reason])).toEqual([
        ['wait', 'peer_eta'], ['intervene_now', 'peer_eta_passed'],
      ]);
      expect(await f.mediator.resumeDueWaits()).toBe(0);
      expect(f.sent).toHaveLength(1);
    } finally {
      f.store.close();
    }
  });

  it('drops a recorded wait once the employee is no longer blocked', async () => {
    let clock = NOW;
    const f = fixture((store) => {
      store.upsertFollowUpThread({ chatId: PEER, employeeName: 'سارة', taskSummary: 'التصميم', ceoChatId: CEO }, NOW);
      store.updateFollowUpThreadState(PEER, { state: 'eta_committed', etaAt: NOW + 90 * MINUTE }, NOW);
      store.updateFollowUpThreadState(EMPLOYEE, { state: 'blocked' }, NOW);
    }, () => clock);
    try {
      await f.run();
      f.store.updateFollowUpThreadState(EMPLOYEE, { state: 'eta_committed', etaAt: NOW + 30 * MINUTE }, NOW + MINUTE);
      clock = NOW + 91 * MINUTE;
      expect(await f.mediator.resumeDueWaits()).toBe(0);
      expect(f.sent).toEqual([]);
      expect(await f.mediator.resumeDueWaits()).toBe(0);
    } finally {
      f.store.close();
    }
  });

  it('gives the first decision again when the same employee message comes back', async () => {
    const f = fixture(() => {});
    try {
      const first = await f.run();
      const again = await f.run();
      expect(first).not.toBeNull();
      expect(again).toEqual(first);
      expect(f.modelCalls()).toBe(1);
      expect(f.store.listConflicts()).toHaveLength(1);
    } finally {
      f.store.close();
    }
  });

  it('never treats the employee as the colleague they wait on', async () => {
    const f = fixture(() => {});
    try {
      await f.mediator.mediate({ thread: f.thread, employeeMessageText: 'مستني الباك اند', peerNameOrRole: 'Backend', sourceMessageId: 'msg-self' });
      expect(f.store.listMediationDecisions(EMPLOYEE)).toEqual([expect.objectContaining({ peerChatId: null, sourceMessageId: 'msg-self' })]);
    } finally {
      f.store.close();
    }
  });

  it('times a wait on a colleague outside the roster by the name the employee gave', async () => {
    const f = fixture(() => {});
    f.store.updateSettings({ mediationMinWaitMinutes: 60 });
    try {
      await f.mediator.mediate({ thread: f.thread, employeeMessageText: 'مستني المحاسب', peerNameOrRole: 'المحاسب', sourceMessageId: 'a' });
      expect(f.store.waitingSince(EMPLOYEE, { chatId: null, name: 'العميل' }, NOW - MINUTE)).toBeUndefined();
      expect(f.store.waitingSince(EMPLOYEE, { chatId: null, name: 'المحاسب' }, NOW - MINUTE)).toBe(NOW);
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

describe('a reply that is not a wait closes the recorded waits (#295)', () => {
  it('closes the waits when the employee reports a time of their own', async () => {
    const EMPLOYEE = '201111104875@s.whatsapp.net';
    const CEO = '201092677269@s.whatsapp.net';
    const store = new CeoExecutiveSettingsStore(':memory:');
    try {
      store.updateSettings({ ceoPhone: '+201092677269', executionMode: 'direct' });
      store.upsertFollowUpThread({ chatId: EMPLOYEE, employeeName: 'قسورة', taskSummary: 'تنفيذ اللاندينج', ceoChatId: CEO });
      store.recordMediationDecision({ threadChatId: EMPLOYEE, peer: { chatId: null, name: 'سارة' }, sourceMessageId: 'old',
        decision: 'wait', reason: 'too_recent', waitUntil: Date.now() + 60 * MINUTE, conflictId: null });
      const handler = new CeoCommandHandler({
        store,
        memoryStore: { getMessages: () => [], saveDraft: () => {}, getDraftOutcome: () => 'waiting' as const, getChat: () => undefined, saveChat: () => {} },
        geminiClient: { generateContent: async () => ({ text: JSON.stringify({ intent: 'eta_committed', etaMinutesFromNow: 30 }) }) },
        sendDirectMessage: async () => {},
        publishSse: () => {},
      });
      await handler.tryHandle({ id: 'm-2', chatId: EMPLOYEE, sender: EMPLOYEE, text: 'هخلص خلال نص ساعة', timestamp: Date.now(), isFromMe: false, type: 'text' });
      expect(store.listMediationDecisions(EMPLOYEE)).toEqual([expect.objectContaining({ sourceMessageId: 'old', closedAt: expect.any(Number) })]);
    } finally {
      store.close();
    }
  });
});

describe('the follow-up tick runs due mediations (#295)', () => {
  it('asks the mediator for due waits on every tick, and a failure there stops nothing', async () => {
    const store = new CeoExecutiveSettingsStore(':memory:');
    try {
      let calls = 0;
      const autopilot = new FollowUpAutopilot({
        store,
        memoryStore: { saveDraft: () => {}, getDraftOutcome: () => 'waiting' as const },
        sendDirectMessage: async () => {},
        publishSse: () => {},
        now: () => NOW,
        resumeMediations: async () => { calls++; throw new Error('model unavailable'); },
      });
      await autopilot.tick();
      await autopilot.tick();
      expect(calls).toBe(2);
    } finally {
      store.close();
    }
  });
});
