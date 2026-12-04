import { afterEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { Hono } from 'hono';
import { migrateCoordinatorSchema } from '../../src/agent/team-coordinator/schema';
import { registerTeamCoordinatorMutationRoutes } from '../../src/server/team-coordinator-mutation-routes';

const workspaceId = '20000000-0000-4000-8000-000000000001';
const actorId = '20000000-0000-4000-8000-000000000002';
const projectId = '20000000-0000-4000-8000-000000000003';
const memberId = '20000000-0000-4000-8000-000000000004';
const objectiveId = '20000000-0000-4000-8000-000000000005';
const mutationId = '20000000-0000-4000-8000-000000000006';

const openDbs: Database[] = [];
const fixedNow = () => Date.UTC(2026, 11, 4, 12, 0, 0);
afterEach(() => {
  while (openDbs.length > 0) openDbs.pop()?.close();
});

function setup(options?: { authenticated?: boolean }) {
  const db = new Database(':memory:');
  openDbs.push(db);
  db.run('PRAGMA foreign_keys = ON;');
  migrateCoordinatorSchema(db);
  const now = fixedNow;
  db.prepare(
    `INSERT INTO tc_projects (workspace_id, project_id)
     VALUES (?, ?)`,
  ).run(workspaceId, projectId);

  const app = new Hono();
  const calls: string[] = [];
  registerTeamCoordinatorMutationRoutes(app, async () => options?.authenticated ?? true, {
    database: db,
    dashboardOwner: { workspaceId, actorId },
    now,
    onEnrollMember: (input) => {
      calls.push(`enroll:${input.memberId}`);
      return { ok: true, memberId: input.memberId, revision: 1 };
    },
    onRevokeMember: (input) => {
      calls.push(`revoke:${input.memberId}`);
      return { ok: true, memberId: input.memberId, status: 'revoked' };
    },
    onObjectiveLifecycle: (input) => {
      calls.push(`objective:${input.action}:${input.objectiveId}`);
      return { ok: true, objectiveId: input.objectiveId, action: input.action, revision: input.expectedRevision + 1 };
    },
    onEmergencyStop: (input) => {
      calls.push(`stop:${input.scope}`);
      return { ok: true, stoppedAt: now(), scope: input.scope };
    },
  });
  return { app, calls };
}

describe('team coordinator mutation routes (TC12)', () => {
  test('enforces authentication and rejects unknown fields or missing idempotency key', async () => {
    const unauth = setup({ authenticated: false });
    const r401 = await unauth.app.request('/api/team-coordinator/v1/members/enroll', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId, memberId, mutationId, displayName: 'Ahmed', zone: 'Africa/Cairo' }),
    });
    expect(r401.status).toBe(401);

    const { app } = setup();
    const r400 = await app.request('/api/team-coordinator/v1/members/enroll', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId, memberId, displayName: 'Ahmed', zone: 'Africa/Cairo', extra: true }),
    });
    expect(r400.status).toBe(400);
  });

  test('enrolls and revokes members, manages objective lifecycle, and triggers emergency stop idempotently', async () => {
    const { app, calls } = setup();
    const enroll = await app.request('/api/team-coordinator/v1/members/enroll', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId, memberId, mutationId, displayName: 'Ahmed', zone: 'Africa/Cairo' }),
    });
    expect(enroll.status).toBe(200);
    expect(await enroll.json()).toEqual({ ok: true, memberId, revision: 1 });

    const revoke = await app.request(`/api/team-coordinator/v1/members/${memberId}/revoke`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId, mutationId, reason: 'opt_out' }),
    });
    expect(revoke.status).toBe(200);

    const pause = await app.request(`/api/team-coordinator/v1/objectives/${objectiveId}/pause`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId, mutationId, expectedRevision: 2 }),
    });
    expect(pause.status).toBe(200);
    expect(await pause.json()).toEqual({ ok: true, objectiveId, action: 'pause', revision: 3 });

    const stop = await app.request('/api/team-coordinator/v1/emergency-stop', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mutationId, scope: 'workspace' }),
    });
    expect(stop.status).toBe(200);
    expect(calls).toEqual([`enroll:${memberId}`, `revoke:${memberId}`, `objective:pause:${objectiveId}`, 'stop:workspace']);
  });
});
