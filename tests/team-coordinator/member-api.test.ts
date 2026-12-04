import { Database } from 'bun:sqlite';
import { afterEach, expect, test } from 'bun:test';
import { Hono } from 'hono';
import { TeamPolicyStore } from '../../src/agent/team-coordinator/policy-store';
import { TeamCoordinatorRepository } from '../../src/agent/team-coordinator/repository';
import { ContactIdentityDirectory } from '../../src/identity/contact-directory';
import { registerDashboardAuth } from '../../src/server/dashboard-auth';
import { registerTeamCoordinatorMemberRoutes } from '../../src/server/team-coordinator-member-routes';

const id = () => crypto.randomUUID();
const now = Date.now();
const token = id();
const path = '/api/team-coordinator/v1/members';
const bearer = { authorization: `Bearer ${token}` };
const close: (() => void)[] = [];
afterEach(() => { for (const cleanup of close.splice(0).toReversed()) cleanup(); });

function fixture(extraMembers = 0) {
  const db = new Database(':memory:');
  const directory = new ContactIdentityDirectory({ dbPath: ':memory:', verifyEvidence: () => true });
  close.push(() => db.close(), () => directory.close());
  db.exec('PRAGMA foreign_keys = ON');
  const repo = new TeamCoordinatorRepository(db);
  const workspaceId = id(), otherWorkspaceId = id(), projectId = id(), deniedProjectId = id(), emptyProjectId = id();
  const authority = { workspaceId, ownerId: id(), coordinatorId: id(), brandId: 'synthetic-roster', transportAccountId: id() };
  const foreignAuthority = { ...authority, workspaceId: otherWorkspaceId, ownerId: id(), brandId: 'synthetic-roster-other' };
  const policy = new TeamPolicyStore(db, authority, directory);
  const foreignPolicy = new TeamPolicyStore(db, foreignAuthority, directory);
  const owner = { workspaceId, actorId: authority.ownerId, role: 'owner' as const };
  const foreignOwner = { workspaceId: otherWorkspaceId, actorId: foreignAuthority.ownerId, role: 'owner' as const };
  for (const key of [projectId, deniedProjectId, emptyProjectId]) repo.createProject(workspaceId, key);
  repo.createProject(otherWorkspaceId, projectId);

  let phone = 15550100123;
  function enroll(project: string, remote = false) {
    const memberId = id(), consentSource = id();
    const jid = `${phone++}@s.whatsapp.net`;
    const alias = `${phone}@lid`;
    const { brandId } = remote ? foreignAuthority : authority;
    directory.observeAlias({ brandId, jid });
    directory.observeAlias({ brandId, jid: alias });
    directory.verifyAliasRelationship({
      brandId, primaryJid: jid, relatedJid: alias, source: 'owner_verified', evidenceRef: consentSource
    });
    const applicationOwner = remote ? foreignOwner : owner;
    (remote ? foreignPolicy : policy).recordEnrollment(applicationOwner, {
      workspaceId: applicationOwner.workspaceId, projectId: project, memberId, jid,
      intent: 'grant', expectedRevision: 0, consentSource
    }, now);
    return { memberId, jid, consentSource };
  }
  const initial = enroll(projectId);
  const revoked = enroll(projectId);
  const reenrolled = enroll(projectId);
  const foreignProject = enroll(deniedProjectId);
  const foreignWorkspace = enroll(projectId, true);
  for (const member of [revoked, reenrolled]) policy.recordEnrollment(owner, {
    workspaceId, projectId, memberId: member.memberId, jid: member.jid,
    intent: 'revoke', expectedRevision: 1, consentSource: id()
  }, now + 1);
  policy.recordEnrollment(owner, {
    workspaceId, projectId, memberId: reenrolled.memberId, jid: reenrolled.jid,
    intent: 'grant', expectedRevision: 2, consentSource: id()
  }, now + 2);
  const extras = Array.from({ length: extraMembers }, () => enroll(projectId));
  const sorted = [
    { memberId: initial.memberId, revision: 1, revoked: false },
    { memberId: revoked.memberId, revision: 2, revoked: true },
    { memberId: reenrolled.memberId, revision: 3, revoked: false },
    ...extras.map(({ memberId }) => ({ memberId, revision: 1, revoked: false }))
  ].toSorted((a, b) => a.memberId < b.memberId ? -1 : a.memberId > b.memberId ? 1 : 0);
  db.exec('PRAGMA query_only = ON');

  const allowed = new Set<string>([projectId, emptyProjectId]);
  let grantChecks = 0;
  function app(enabled = true, credential: string = token) {
    const instance = new Hono();
    const verified = registerDashboardAuth(instance, credential);
    registerTeamCoordinatorMemberRoutes(instance, verified, enabled ? {
      database: db, dashboardOwner: owner,
      canReadProject(scope, handle) {
        expect(handle).toBe(db);
        expect(handle.inTransaction).toBe(true);
        grantChecks++;
        return scope.workspaceId === workspaceId && scope.actorId === authority.ownerId && allowed.has(scope.projectId);
      }
    } : undefined);
    return instance;
  }
  return {
    app, query: '?projectId=' + projectId, sorted, initial, revoked, reenrolled, foreignProject, foreignWorkspace,
    deniedProjectId, emptyProjectId, authority, allowed, grantChecks: () => grantChecks,
    enrollments: () => db.query('SELECT * FROM tc_enrollments ORDER BY workspace_id, project_id, member_id, revision').all()
  };
}

test('owner sees only latest scoped enrollment revision and revocation flag over bounded pages', async () => {
  const f = fixture();
  const app = f.app();
  const previous = f.enrollments();
  const first = await app.request(path + f.query + '&limit=2', { headers: bearer });
  expect(first.status).toBe(200);
  expect(first.headers.get('cache-control')).toBe('no-store');
  const cursor = f.sorted[1]?.memberId;
  const raw = await first.text();
  expect(JSON.parse(raw)).toEqual({ members: f.sorted.slice(0, 2), nextCursor: cursor });
  for (const privateValue of [f.initial.jid, f.revoked.jid, f.reenrolled.jid, f.initial.consentSource,
    f.foreignProject.memberId, f.foreignWorkspace.memberId, f.authority.transportAccountId, 'record_json']) {
    expect(raw).not.toContain(privateValue);
  }
  const next = await app.request(path + f.query + '&afterMemberId=' + cursor, { headers: bearer });
  expect(await next.json()).toEqual({ members: f.sorted.slice(2), nextCursor: null });
  const last = await app.request(path + f.query + '&afterMemberId=' + f.sorted.at(-1)?.memberId, { headers: bearer });
  expect(await last.json()).toEqual({ members: [], nextCursor: null });
  const empty = await app.request(path + '?projectId=' + f.emptyProjectId, { headers: bearer });
  expect(await empty.json()).toEqual({ members: [], nextCursor: null });
  expect(f.enrollments()).toEqual(previous);
});

test('default pagination stops at 20 unique members despite historical enrollment revisions', async () => {
  const f = fixture(19);
  const app = f.app();
  const cursor = f.sorted[19]?.memberId;
  const first = await app.request(path + f.query, { headers: bearer });
  expect(first.status).toBe(200);
  expect(await first.json()).toEqual({ members: f.sorted.slice(0, 20), nextCursor: cursor });
  const second = await app.request(path + f.query + '&afterMemberId=' + cursor, { headers: bearer });
  expect(second.status).toBe(200);
  expect(await second.json()).toEqual({ members: f.sorted.slice(20), nextCursor: null });
});

test('disabled, tokenless, and unauthenticated requests never invoke roster grants', async () => {
  const f = fixture();
  const disabled = await f.app(false).request(path + f.query, { headers: bearer });
  expect(disabled.status).toBe(503);
  expect(disabled.headers.get('cache-control')).toBe('no-store');
  expect((await f.app(true, '').request(path + f.query)).status).toBe(401);
  const app = f.app();
  expect((await app.request(path + f.query)).status).toBe(401);
  expect(f.grantChecks()).toBe(0);
  const login = await app.request('/api/auth/session', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token })
  });
  expect(login.status).toBe(200);
  const cookie = login.headers.get('set-cookie')?.split(';')[0] ?? '';
  expect(cookie).not.toBe('');
  expect((await app.request(path + f.query, { headers: { cookie } })).status).toBe(200);
  await app.request('/api/auth/session', { method: 'DELETE', headers: { cookie } });
  expect((await app.request(path + f.query, { headers: { cookie } })).status).toBe(401);
});

test('closed bounded roster query and scope-denied cursors never disclose others', async () => {
  const f = fixture();
  const app = f.app();
  for (const suffix of ['&limit=21', '&limit=1&limit=2', '&limit=0', '&afterMemberId=not-an-id', '&owner=' + id(), '&limit=' + '1'.repeat(520)]) {
    expect((await app.request(path + f.query + suffix, { headers: bearer })).status).toBe(400);
  }
  expect(f.grantChecks()).toBe(0);
  const denied = await app.request(path + '?projectId=' + f.deniedProjectId, { headers: bearer });
  expect(denied.status).toBe(404);
  const error = await denied.text();
  for (const cursor of [f.foreignProject.memberId, f.foreignWorkspace.memberId, id()]) {
    const response = await app.request(path + f.query + '&afterMemberId=' + cursor, { headers: bearer });
    expect(response.status).toBe(404);
    expect(await response.text()).toBe(error);
  }
  f.allowed.clear();
  const revoked = await app.request(path + f.query, { headers: bearer });
  expect(revoked.status).toBe(404);
  expect(await revoked.text()).toBe(error);
  expect((await app.request(path + f.query, { method: 'POST', headers: bearer })).status).toBe(404);
});
