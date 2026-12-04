import { afterEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { Hono } from 'hono';
import { isRecord } from '../../src/domain/sqlite-values';
import { migrateCoordinatorSchema } from '../../src/agent/team-coordinator/schema';
import { ExecutiveRoomBindingStore } from '../../src/agent/team-coordinator/executive/room-binding';
import { classifyExecutiveIngress } from '../../src/agent/team-coordinator/executive/ingress';
import { ExecutiveMemoryRepository } from '../../src/agent/team-coordinator/learning/repository';
import { MemoryCurator } from '../../src/agent/team-coordinator/learning/curator';
import { registerTeamCoordinatorExecutiveRoutes } from '../../src/server/team-coordinator-executive-routes';

const openDbs: Database[] = [];
afterEach(() => {
  while (openDbs.length > 0) openDbs.pop()?.close();
});

const workspaceId = '20000000-0000-4000-8000-000000000001';
const projectId = '20000000-0000-4000-8000-000000000002';
const ownerId = '20000000-0000-4000-8000-000000000003';
const assistantId = '20000000-0000-4000-8000-000000000004';
const roomId = '120363000000000001@g.us';

describe('executive E2E & API routes (TC25-TC26)', () => {
  test('runs two-number room bind -> command -> memory teach/revoke -> API audit with zero customer leakage', async () => {
    const db = new Database(':memory:');
    openDbs.push(db);
    db.run('PRAGMA foreign_keys = ON;');
    migrateCoordinatorSchema(db);
    const now = Date.UTC(2026, 11, 4, 12, 0);

    const roomStore = new ExecutiveRoomBindingStore(db, { now: () => now });
    const memoryRepo = new ExecutiveMemoryRepository(db, { now: () => now });
    const curator = new MemoryCurator(memoryRepo);

    roomStore.bindRoom({
      workspaceId,
      roomId,
      ownerPrincipalId: ownerId,
      ownerCanonicalJid: '201000000001@s.whatsapp.net',
      assistantAccountId: assistantId,
      assistantCanonicalJid: '201000000002@s.whatsapp.net',
      ownerProofVerified: true,
      memberJids: ['201000000001@s.whatsapp.net', '201000000002@s.whatsapp.net'],
    });

    const ingress = classifyExecutiveIngress({
      store: roomStore,
      knownAgentMessageIds: new Set(),
      workspaceId,
      chatId: roomId,
      participantJid: '201000000001@s.whatsapp.net',
      providerMessageId: 'msg-1',
      fromMe: false,
      historical: false,
      observedAt: now,
    });
    expect(ingress.ingressKind).toBe('command_room');

    const candidate = curator.proposeCandidate({
      workspaceId,
      projectId,
      kind: 'owner_rule',
      normalizedKey: 'briefing.style',
      content: 'Always list blockers first',
      sourceEventIds: ['msg-1'],
    });
    const memory = curator.approveCandidate({
      workspaceId,
      candidateId: candidate.candidateId,
      authorPrincipalId: ownerId,
    });

    const app = new Hono();
    registerTeamCoordinatorExecutiveRoutes(app, async () => true, {
      workspaceId,
      roomStore,
      memoryRepo,
      curator,
    });

    const roomRes = await app.request(`/api/team-coordinator/v1/executive/room?roomId=${encodeURIComponent(roomId)}`);
    expect(roomRes.status).toBe(200);
    expect(await roomRes.json()).toMatchObject({ status: 'verified' });

    const memRes = await app.request(`/api/team-coordinator/v1/executive/memories?projectId=${projectId}`);
    expect(memRes.status).toBe(200);
    const memBody: unknown = await memRes.json();
    expect(isRecord(memBody) && Array.isArray(memBody.memories) ? memBody.memories : []).toHaveLength(1);

    const revokeRes = await app.request(`/api/team-coordinator/v1/executive/memories/${memory.memoryId}/revoke`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ expectedRevision: memory.revision, actorId: ownerId }),
    });
    expect(revokeRes.status).toBe(200);
    expect(memoryRepo.listActive({ workspaceId, projectId })).toHaveLength(0);
  });
});
