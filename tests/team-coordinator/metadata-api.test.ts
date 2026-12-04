import { Database } from 'bun:sqlite';
import { afterEach, expect, test } from 'bun:test';
import { Hono } from 'hono';
import { TeamCoordinatorRepository } from '../../src/agent/team-coordinator/repository';
import { registerDashboardAuth } from '../../src/server/dashboard-auth';
import { registerTeamCoordinatorMetadataRoutes, type TeamCoordinatorMetadataRoutes } from '../../src/server/team-coordinator-metadata-routes';

const id = () => crypto.randomUUID();
const path = '/api/team-coordinator/v1';
const databases = new Set<Database>();
afterEach(() => { for (const db of databases) db.close(); databases.clear(); });

function fixture(count = 3) {
  const db = new Database(':memory:');
  databases.add(db);
  db.exec('PRAGMA foreign_keys = ON');
  const repository = new TeamCoordinatorRepository(db);
  const workspaceId = id(), actorId = id(), projectId = id(), emptyProjectId = id(), deniedProjectId = id();
  const foreignWorkspaceId = id(), ownerToken = id();
  const project = { workspaceId, projectId };
  const allowed = new Set<string>([projectId, emptyProjectId]);
  const ids = Array.from({ length: count }, id).toSorted((a, b) => a < b ? -1 : a > b ? 1 : 0);
  const foreignId = id();
  for (const key of [projectId, emptyProjectId, deniedProjectId]) repository.createProject(workspaceId, key);
  repository.createProject(foreignWorkspaceId, projectId);
  for (const objectiveId of ids) repository.createObjective({ ...project, objectiveId });
  repository.createObjective({ workspaceId, projectId: deniedProjectId, objectiveId: foreignId });
  repository.createObjective({ workspaceId: foreignWorkspaceId, projectId, objectiveId: id() });
  db.exec('PRAGMA query_only = ON');
  let grantReads = 0;
  const config: TeamCoordinatorMetadataRoutes = {
    database: db, dashboardOwner: { actorId, workspaceId },
    canReadProject: (scope, handle) => {
      expect(handle).toBe(db);
      expect(handle.inTransaction).toBe(true);
      grantReads++;
      return scope.actorId === actorId && scope.workspaceId === workspaceId && allowed.has(scope.projectId);
    },
  };
  function app(token: string = ownerToken, enabled = true) {
    const server = new Hono();
    const owner = registerDashboardAuth(server, token);
    registerTeamCoordinatorMetadataRoutes(server, owner, enabled ? config : undefined);
    return server;
  }
  const get = (server: Hono, endpoint: string, query: string = `projectId=${projectId}`, token: string = ownerToken) =>
    server.request(`${path}/${endpoint}?${query}`, { headers: { authorization: `Bearer ${token}` } });
  return { app, projectId, emptyProjectId, deniedProjectId, foreignId, ids, get, allowed, grantReads: () => grantReads };
}

test('only actual scoped objective IDs appear in stable bounded pages', async () => {
  const f = fixture();
  const app = f.app();
  const page = await f.get(app, 'objectives', `projectId=${f.projectId}&limit=2`);
  expect(page.status).toBe(200);
  expect(page.headers.get('cache-control')).toBe('no-store');
  const [first, second, third] = f.ids;
  expect(await page.json()).toEqual({ objectives: [{ id: first }, { id: second }], nextCursor: second });
  const more = await f.get(app, 'objectives', `projectId=${f.projectId}&afterObjectiveId=${second}`);
  expect(await more.json()).toEqual({ objectives: [{ id: third }], nextCursor: null });
  const last = await f.get(app, 'objectives', `projectId=${f.projectId}&afterObjectiveId=${third}`);
  expect(await last.json()).toEqual({ objectives: [], nextCursor: null });
  const empty = await f.get(app, 'objectives', `projectId=${f.emptyProjectId}`);
  expect(await empty.json()).toEqual({ objectives: [], nextCursor: null });
});

test('capabilities are limited to this authorized slice and reevaluate owner project access on each read', async () => {
  const f = fixture();
  const app = f.app();
  const current = await f.get(app, 'capabilities');
  expect(current.status).toBe(200);
  expect(current.headers.get('cache-control')).toBe('no-store');
  expect(await current.json()).toEqual({ objectives: true, liveEffects: false });
  f.allowed.delete(f.projectId);
  expect((await f.get(app, 'capabilities')).status).toBe(404);
  expect((await f.get(app, 'objectives')).status).toBe(404);
});

test('denied or missing projects and foreign or missing cursors are indistinguishable', async () => {
  const f = fixture();
  const app = f.app();
  const missingProject = id();
  f.allowed.add(missingProject);
  const responses = await Promise.all([
    f.get(app, 'objectives', `projectId=${missingProject}`),
    f.get(app, 'objectives', `projectId=${f.deniedProjectId}`),
    f.get(app, 'objectives', `projectId=${f.projectId}&afterObjectiveId=${f.foreignId}`),
    f.get(app, 'objectives', `projectId=${f.projectId}&afterObjectiveId=${id()}`),
    f.get(app, 'capabilities', `projectId=${missingProject}`),
    f.get(app, 'capabilities', `projectId=${f.deniedProjectId}`),
  ]);
  for (const response of responses) {
    expect(response.status).toBe(404);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ error: 'TEAM_METADATA_NOT_FOUND' });
  }
});

test('disabled, tokenless and invalid input never read scoped metadata', async () => {
  const f = fixture();
  const app = f.app();
  expect((await f.get(f.app(undefined, false), 'objectives')).status).toBe(503);
  expect((await f.get(f.app(''), 'capabilities')).status).toBe(401);
  expect((await f.get(app, 'objectives', undefined, id())).status).toBe(401);
  for (const query of ['', 'projectId=bad', `projectId=${f.projectId}&limit=21`,
    `projectId=${f.projectId}&limit=01`, `projectId=${f.projectId}&projectId=${f.projectId}`,
    `projectId=${f.projectId}&workspaceId=${id()}`, `projectId=${f.projectId}&bad=${'a'.repeat(513)}`]) {
    const invalid = await f.get(app, 'objectives', query);
    expect(invalid.status).toBe(400);
    expect(invalid.headers.get('cache-control')).toBe('no-store');
  }
  expect((await f.get(app, 'capabilities', `projectId=${f.projectId}&limit=1`)).status).toBe(400);
  expect(f.grantReads()).toBe(0);
});

test('default pagination never returns more than 20 records', async () => {
  const f = fixture(21);
  const page = await f.get(f.app(), 'objectives');
  expect(await page.json()).toEqual({
    objectives: f.ids.slice(0, 20).map(objectiveId => ({ id: objectiveId })),
    nextCursor: f.ids[19],
  });
});
