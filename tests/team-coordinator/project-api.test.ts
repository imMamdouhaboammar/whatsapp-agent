import { Database } from 'bun:sqlite';
import { afterEach, expect, test } from 'bun:test';
import { Hono } from 'hono';
import { TeamCoordinatorRepository } from '../../src/agent/team-coordinator/repository';
import { registerDashboardAuth } from '../../src/server/dashboard-auth';
import { registerTeamCoordinatorProjectRoutes } from '../../src/server/team-coordinator-project-routes';

const id = () => crypto.randomUUID();
const path = '/api/team-coordinator/v1/projects';
const token = id();
const headers = { authorization: `Bearer ${token}` };
const close: (() => void)[] = [];
afterEach(() => { for (const cleanup of close.splice(0)) cleanup(); });

function fixture(count = 3) {
  const db = new Database(':memory:');
  close.push(() => db.close());
  db.exec('PRAGMA foreign_keys = ON');
  const repository = new TeamCoordinatorRepository(db);
  const actorId = id(), workspaceId = id(), otherWorkspace = id();
  const visible = Array.from({ length: count }, id).toSorted();
  const unlisted = id(), denied = id(), missing = id(), foreign = id();
  for (const projectId of [...visible, unlisted, denied]) repository.createProject(workspaceId, projectId);
  repository.createProject(otherWorkspace, foreign);
  // The trusted candidate list may include stale installations. Only actual rows for this workspace can appear.
  const listed = [...visible.toReversed(), denied, missing, foreign];
  const currentGrants = new Set<string>([...visible, missing, foreign, unlisted]);
  const checked = new Set<string>();
  let grantReads = 0;
  db.exec('PRAGMA query_only = ON');
  function app(options: { explicitlyEmpty?: boolean; candidateIds?: readonly string[]; missingList?: boolean; credential?: string } = {}) {
    const server = new Hono();
    const ownerVerified = registerDashboardAuth(server, options.credential ?? token);
    registerTeamCoordinatorProjectRoutes(server, ownerVerified, {
      database: db,
      dashboardOwner: { actorId, workspaceId },
      candidateProjectIds: options.missingList ? undefined : options.explicitlyEmpty ? [] : options.candidateIds ?? listed,
      canReadProject(scope, handle) {
        expect(handle).toBe(db);
        expect(handle.inTransaction).toBe(true);
        expect(scope.workspaceId).toBe(workspaceId);
        expect(scope.actorId).toBe(actorId);
        grantReads++;
        checked.add(scope.projectId);
        return currentGrants.has(scope.projectId);
      }
    });
    return server;
  }
  return { app, visible, unlisted, denied, missing, foreign, listed, currentGrants, checked, grantReads: () => grantReads,
    rows: () => db.query('SELECT workspace_id, project_id FROM tc_projects ORDER BY workspace_id,project_id').all() };
}

test('catalog returns only real installed authorized project IDs, deduped and stably paginated', async () => {
  const f = fixture();
  const rows = f.rows();
  const cursor = f.visible[1];
  const app = f.app({ candidateIds: [...f.listed, ...f.visible] });
  const first = await app.request(path + '?limit=2', { headers });
  expect(first.status).toBe(200);
  expect(first.headers.get('cache-control')).toBe('no-store');
  expect(await first.json()).toEqual({ projects: f.visible.slice(0, 2).map(projectId => ({ id: projectId })), nextCursor: cursor });
  const second = await app.request(path + '?afterProjectId=' + cursor, { headers });
  expect(second.status).toBe(200);
  expect(await second.json()).toEqual({ projects: f.visible.slice(2).map(projectId => ({ id: projectId })), nextCursor: null });
  const last = await app.request(path + '?afterProjectId=' + f.visible.at(-1), { headers });
  expect(await last.json()).toEqual({ projects: [], nextCursor: null });
  expect(f.checked.has(f.unlisted)).toBe(false);
  expect(f.rows()).toEqual(rows);
});

test('default cap of 20 returns exactly authorized next cursor across a bounded configured catalog', async () => {
  const f = fixture(21);
  const app = f.app();
  const first = await app.request(path, { headers });
  expect(first.status).toBe(200);
  const cursor = f.visible[19];
  expect(await first.json()).toEqual({ projects: f.visible.slice(0, 20).map(projectId => ({ id: projectId })), nextCursor: cursor });
  const second = await app.request(path + '?afterProjectId=' + cursor, { headers });
  expect(await second.json()).toEqual({ projects: f.visible.slice(20).map(projectId => ({ id: projectId })), nextCursor: null });
});

test('invalid or missing candidates are disabled, tokenless legacy grants nothing, and valid auth cookies are honored', async () => {
  const f = fixture();
  for (const app of [f.app({ missingList: true }), f.app({ candidateIds: ['invalid'] }),
    f.app({ candidateIds: Array.from({ length: 101 }, () => f.visible[0] ?? id()) })]) {
    const response = await app.request(path, { headers });
    expect(response.status).toBe(503);
    expect(response.headers.get('cache-control')).toBe('no-store');
  }
  expect((await f.app({ credential: '' }).request(path)).status).toBe(401);
  const app = f.app({ explicitlyEmpty: true });
  expect((await app.request(path)).status).toBe(401);
  expect(f.grantReads()).toBe(0);
  const login = await app.request('/api/auth/session', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token })
  });
  expect(login.status).toBe(200);
  const cookie = login.headers.get('set-cookie')?.split(';')[0] ?? '';
  expect(cookie).not.toBe('');
  const accepted = await app.request(path, { headers: { cookie } });
  expect(accepted.status).toBe(200);
  expect(await accepted.json()).toEqual({ projects: [], nextCursor: null });
  await app.request('/api/auth/session', { method: 'DELETE', headers: { cookie } });
  expect((await app.request(path, { headers: { cookie } })).status).toBe(401);
});

test('malformed and unauthorized cursors reveal no distinction, including after grant revocation', async () => {
  const f = fixture();
  const app = f.app();
  for (const query of ['limit=0', 'limit=21', 'limit=2&limit=3', 'afterProjectId=malformed',
    'workspaceId=' + id(), 'actorId=' + id(), 'projectId=' + id(), 'limit=' + '1'.repeat(520)]) {
    expect((await app.request(path + '?' + query, { headers })).status).toBe(400);
  }
  expect(f.grantReads()).toBe(0);
  const cursor = f.visible[0];
  if (!cursor) throw new Error('Expected visible project');
  expect((await app.request(path + '?afterProjectId=' + cursor, { headers })).status).toBe(200);
  f.currentGrants.delete(cursor);
  for (const denied of [f.unlisted, f.denied, f.missing, f.foreign, cursor, id()]) {
    const response = await app.request(path + '?afterProjectId=' + denied, { headers });
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: 'TEAM_PROJECTS_NOT_FOUND' });
  }
  const latest = await app.request(path, { headers });
  expect(await latest.json()).toEqual({ projects: f.visible.slice(1).map(projectId => ({ id: projectId })), nextCursor: null });
  expect((await app.request(path, { method: 'POST', headers })).status).toBe(404);
});
