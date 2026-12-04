import { afterEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { migrateCoordinatorSchema } from '../../src/agent/team-coordinator/schema';
import { ExecutiveRoomBindingStore } from '../../src/agent/team-coordinator/executive/room-binding';
import { classifyExecutiveIngress } from '../../src/agent/team-coordinator/executive/ingress';

const openDbs: Database[] = [];
afterEach(() => {
  while (openDbs.length > 0) openDbs.pop()?.close();
});

const workspaceId = '20000000-0000-4000-8000-000000000001';
const ownerPrincipalId = '20000000-0000-4000-8000-000000000002';
const assistantAccountId = '20000000-0000-4000-8000-000000000003';
const roomId = '120363000000000001@g.us';

describe('executive command-room ingress (TC18)', () => {
  test('classifies verified owner, agent_echo via SendLedger, manual_or_unknown, and denies history/replay/unverified', () => {
    const db = new Database(':memory:');
    openDbs.push(db);
    db.run('PRAGMA foreign_keys = ON;');
    migrateCoordinatorSchema(db);
    const now = Date.UTC(2026, 11, 4, 12, 0, 0);

    const store = new ExecutiveRoomBindingStore(db, { now: () => now });
    store.bindRoom({
      workspaceId,
      roomId,
      ownerPrincipalId,
      ownerCanonicalJid: '201000000001@s.whatsapp.net',
      assistantAccountId,
      assistantCanonicalJid: '201000000002@s.whatsapp.net',
      ownerProofVerified: true,
      memberJids: ['201000000001@s.whatsapp.net', '201000000002@s.whatsapp.net'],
    });

    const knownAgentMessageIds = new Set(['msg-agent-1']);

    const ownerMsg = classifyExecutiveIngress({
      store,
      knownAgentMessageIds,
      workspaceId,
      chatId: roomId,
      participantJid: '201000000001@s.whatsapp.net',
      providerMessageId: 'msg-owner-1',
      fromMe: false,
      historical: false,
      observedAt: now,
    });
    expect(ownerMsg.ingressKind).toBe('command_room');
    expect(ownerMsg.origin).toBe('verified_owner');
    expect(ownerMsg.customerFallbackAllowed).toBe(false);

    const echoMsg = classifyExecutiveIngress({
      store,
      knownAgentMessageIds,
      workspaceId,
      chatId: roomId,
      participantJid: '201000000002@s.whatsapp.net',
      providerMessageId: 'msg-agent-1',
      fromMe: true,
      historical: false,
      observedAt: now,
    });
    expect(echoMsg.ingressKind).toBe('ignore');
    expect(echoMsg.origin).toBe('agent_echo');
    expect(echoMsg.customerFallbackAllowed).toBe(false);

    const manualMsg = classifyExecutiveIngress({
      store,
      knownAgentMessageIds,
      workspaceId,
      chatId: roomId,
      participantJid: '201000000002@s.whatsapp.net',
      providerMessageId: 'msg-manual-1',
      fromMe: true,
      historical: false,
      observedAt: now,
    });
    expect(manualMsg.ingressKind).toBe('ignore');
    expect(manualMsg.origin).toBe('manual_or_unknown');
    expect(manualMsg.manualTakeoverDetected).toBe(true);

    const historyMsg = classifyExecutiveIngress({
      store,
      knownAgentMessageIds,
      workspaceId,
      chatId: roomId,
      participantJid: '201000000001@s.whatsapp.net',
      providerMessageId: 'msg-hist-1',
      fromMe: false,
      historical: true,
      observedAt: now,
    });
    expect(historyMsg.ingressKind).toBe('quarantine');
    expect(historyMsg.origin).toBe('unverified');
    expect(historyMsg.customerFallbackAllowed).toBe(false);
  });
});
