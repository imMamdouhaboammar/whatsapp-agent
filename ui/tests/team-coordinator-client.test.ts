import { describe, expect, test } from 'bun:test';
import { createTeamCoordinatorReadClient } from '../src/api/team-coordinator';

const projectId = '10000000-0000-4000-8000-000000000001';
const workspaceId = '10000000-0000-4000-8000-000000000002';
const objectiveId = '10000000-0000-4000-8000-000000000003';
const taskId = '10000000-0000-4000-8000-000000000004';
const cutoffAt = 1_800_000_000_000;
const task = { objectiveId, taskId, state: 'assigned', health: 'unknown', dueAt: null, overdue: false };
const detailedTask = { ...task, revision: 0, zone: 'UTC', criterionCount: 1 };
const proof = { substantiation: 'not_submitted', evidence: [], source: { taskEventAt: cutoffAt, observedAt: null, ageMs: null } };
const cursor = { objectiveId, taskId };
const taskPage = { projectId, cutoffAt, tasks: [detailedTask], nextCursor: cursor };
const taskDetail = { projectId, cutoffAt, ...detailedTask, ...proof };
const digest = { workspaceId, projectId, cutoffAt, sources: { dependencies: 'unavailable', approvals: 'available' },
  tasks: [{ ...task, ...proof, blocker: null, dependencies: null, decisions: { items: [], hasMore: false } }],
  nextCursor: cursor, counts: { basis: 'page', onPage: 1, reviewedComplete: 0, selfAttestedComplete: 0,
    participantClaims: 0, unknown: 0, overdueOpen: 0 } };
const objectives = { objectives: [{ id: objectiveId }], nextCursor: objectiveId };
const caps = { objectives: true, liveEffects: false };
const blockedTimeline = { projectId, taskId, cutoffAt, revision: 1, nextCursor: { revision: 0 },
  blockedByCutoff: true, events: [] };

describe('team coordinator readonly client', () => {
  test('maps the six real GET paths, bounds and cursor parameter names', async () => {
    const queues: unknown[] = [digest, taskPage, taskDetail, blockedTimeline, objectives, caps];
    const seen: string[] = [];
    const fetcher = async (url: string, init: RequestInit) => {
      expect(init).toMatchObject({ method: 'GET', cache: 'no-store', credentials: 'same-origin', redirect: 'error' });
      expect(init.body).toBeUndefined();
      expect(init.headers).toBeUndefined();
      seen.push(url);
      return Response.json(queues.shift());
    };
    const api = createTeamCoordinatorReadClient(fetcher);
    expect(await api.digest(projectId, { after: cursor, limit: 1 })).toEqual(digest);
    expect(await api.listTasks(projectId)).toEqual(taskPage);
    expect(await api.getTask(projectId, taskId)).toEqual(taskDetail);
    expect(await api.getTimeline(projectId, taskId, { after: { revision: 0 }, limit: 1 })).toEqual(blockedTimeline);
    expect(await api.listObjectives(projectId, { after: objectiveId })).toEqual(objectives);
    expect(await api.getCapabilities(projectId)).toEqual(caps);
    const prefix = '/api/team-coordinator/v1';
    expect(seen).toEqual([
      `${prefix}/digest?projectId=${projectId}&limit=1&afterObjectiveId=${objectiveId}&afterTaskId=${taskId}`,
      `${prefix}/tasks?projectId=${projectId}`,
      `${prefix}/tasks/${taskId}?projectId=${projectId}`,
      `${prefix}/tasks/${taskId}/timeline?projectId=${projectId}&limit=1&afterRevision=0`,
      `${prefix}/objectives?projectId=${projectId}&afterObjectiveId=${objectiveId}`,
      `${prefix}/capabilities?projectId=${projectId}`,
    ]);
  });

  test('preserves a blocked first cursor without inventing available revisions', async () => {
    const api = createTeamCoordinatorReadClient(async () => Response.json({ ...blockedTimeline, nextCursor: null }));
    expect(await api.getTimeline(projectId, taskId)).toMatchObject({ blockedByCutoff: true, nextCursor: null, events: [] });
  });

  test('preserves status for owner-required, unavailable, and generic not found without server content', async () => {
    for (const status of [401, 503, 404]) {
      const api = createTeamCoordinatorReadClient(async () => Response.json({ error: 'synthetic private upstream detail' }, { status }));
      expect(api.getCapabilities(projectId)).rejects.toMatchObject({
        name: 'ApiError', status, message: 'Team coordinator read failed',
      });
    }
  });

  test('propagates abort through fetch and never starts a pre-aborted request', async () => {
    const controller = new AbortController();
    let calls = 0;
    const api = createTeamCoordinatorReadClient(async (_url, init) => {
      calls++;
      expect(init.signal).toBe(controller.signal);
      return await new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
      });
    });
    const request = api.getCapabilities(projectId, { signal: controller.signal });
    controller.abort();
    expect(request).rejects.toMatchObject({ name: 'AbortError' });
    expect(api.getCapabilities(projectId, { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(calls).toBe(1);
  });

  test('rejects invalid input and malformed or mis-scoped responses without returning private fields', async () => {
    let calls = 0;
    const methods = [
      createTeamCoordinatorReadClient(async () => { calls++; return Response.json(caps); })
        .getTimeline('invalid', taskId),
      createTeamCoordinatorReadClient(async () => Response.json({ ...taskDetail, projectId: workspaceId }))
        .getTask(projectId, taskId),
      createTeamCoordinatorReadClient(async () => Response.json({ ...taskDetail, rawBody: 'private synthetic' }))
        .getTask(projectId, taskId),
      createTeamCoordinatorReadClient(async () => Response.json({ ...blockedTimeline, events: [{ kind: 'surprise' }] }))
        .getTimeline(projectId, taskId),
      createTeamCoordinatorReadClient(async () => new Response('<html></html>', { headers: { 'content-type': 'text/html' } }))
        .getCapabilities(projectId),
      createTeamCoordinatorReadClient(async () => new Response('{', { headers: { 'content-type': 'application/json' } }))
        .getCapabilities(projectId),
    ];
    for (const result of await Promise.allSettled(methods)) {
      expect(result).toMatchObject({ status: 'rejected', reason: { name: 'ApiError' } });
    }
    expect(calls).toBe(0);
  });
});
