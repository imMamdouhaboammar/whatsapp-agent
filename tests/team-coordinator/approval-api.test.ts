import { Database } from 'bun:sqlite';
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TeamApprovalStore } from '../../src/agent/team-coordinator/approval-store';
import { teamApprovalDigest, type TeamTextInput } from '../../src/agent/team-coordinator/delivery';
import { type TeamPolicyRuntime } from '../../src/agent/team-coordinator/policy';
import { TeamPolicyStore } from '../../src/agent/team-coordinator/policy-store';
import { TeamCoordinatorRepository } from '../../src/agent/team-coordinator/repository';
import { ContactIdentityDirectory } from '../../src/identity/contact-directory';

import { Hono } from 'hono';
import { registerDashboardAuth } from '../../src/server/dashboard-auth';
import { registerTeamCoordinatorApprovalRoutes, type TeamCoordinatorApprovalRoutes } from '../../src/server/team-coordinator-approval-routes';

const id = () => crypto.randomUUID();
const now = 1_800_000_000_000;
const jid = '15550100123@s.whatsapp.net';
const cleanup: (() => void)[] = [];
afterEach(() => { for (const close of cleanup.splice(0).toReversed()) close(); });

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'tc-approval-'));
  cleanup.push(() => rmSync(dir, { force: true, recursive: true }));
  const scope = { workspaceId: id(), projectId: id(), objectiveId: id() };
  const authority = { workspaceId: scope.workspaceId, ownerId: id(), coordinatorId: id(),
    brandId: 'synthetic', transportAccountId: id() };
  const owner = { workspaceId: scope.workspaceId, actorId: authority.ownerId, role: 'owner' as const };
  const coordinator = { workspaceId: scope.workspaceId, actorId: authority.coordinatorId, role: 'coordinator' as const };
  const memberId = id(), taskId = id(), criterionId = id(), grantId = id(), source = id();
  const directory = new ContactIdentityDirectory({ verifyEvidence: () => true });
  cleanup.push(() => directory.close());
  directory.observeAlias({ brandId: authority.brandId, jid });
  directory.observeAlias({ brandId: authority.brandId, jid: '90123@lid' });
  directory.verifyAliasRelationship({ brandId: authority.brandId, primaryJid: jid, relatedJid: '90123@lid',
    source: 'owner_verified', evidenceRef: source });
  const handles = new Set<Database>();
  cleanup.push(() => { for (const handle of handles) handle.close(); });
  function open() {
    const db = new Database(join(dir, 'approval.db'));
    db.exec('PRAGMA foreign_keys = ON');
    handles.add(db);
    return db;
  }
  const db = open();
  const tasks = new TeamCoordinatorRepository(db);
  const grants = new TeamPolicyStore(db, authority, directory);
  tasks.createProject(scope.workspaceId, scope.projectId);
  tasks.createObjective(scope);
  tasks.commitTask({ kind: 'create', task: { ...scope, id: taskId, assigneeId: memberId, title: 'Synthetic task',
    dueAt: now + 90_000, zone: 'UTC', state: 'proposed', health: 'unknown', revision: 0, criteriaIds: [criterionId] },
  criteria: [{ ...scope, id: criterionId, taskId, verification: 'reviewer_evidence', reviewerId: owner.actorId }],
  mutationId: id(), actorId: owner.actorId, occurredAt: now, outboxId: id() });
  tasks.commitTask({ ...scope, kind: 'transition', taskId, command: { kind: 'assign', expectedRevision: 0 },
    mutationId: id(), actorId: owner.actorId, occurredAt: now, outboxId: id() });
  grants.recordEnrollment(owner, { ...scope, memberId, jid, intent: 'grant', consentSource: source, expectedRevision: 0 }, now);
  grants.issueGrant(owner, { ...scope, grantId, expectedRevision: 0, memberIds: [memberId], actions: ['ask'],
    purpose: 'synthetic-review', mode: 'copilot', maxActions: 2, startsAt: now, endsAt: now + 120_000,
    policyRevision: 2, approvedInstructionIds: [] });
  const input: TeamTextInput = { sourceKind: 'team', sourceId: id(), sourceRevision: 1, policyRevision: 2,
    actionKind: 'text', chatId: jid, text: 'Synthetic content', expiresAt: now + 60_000,
    recipientBinding: directory.bindRecipient({ brandId: authority.brandId, jid }),
    team: { ...scope, taskId, taskRevision: 1, memberId, enrollmentRevision: 1, consentGeneration: 1,
      grantId, grantRevision: 1, approvalId: id(), approvalRevision: 1, transportAccountId: authority.transportAccountId,
      action: 'ask' } };
  const runtime: TeamPolicyRuntime = { now, policyRevision: 2, projectMode: 'copilot', chatMode: 'autopilot',
    usedActions: 0, paused: false, risk: 'standard',
    delivery: { transport: 'meta-cloud', transportAccountId: authority.transportAccountId, releaseApproved: true,
      recipientOptIn: true, humanEscalation: true, initiating: false, lastInboundAt: now - 100, approvedTemplate: false } };
  const context = { purpose: 'synthetic-review' };
  const store = new TeamApprovalStore(db, authority, directory);
  const propose = () => store.propose(coordinator, input, context, runtime);
  propose();
  const token = id();
  let allowed = true;
  let reads = 0;
  let current = runtime;
  const config: TeamCoordinatorApprovalRoutes = {
    database: db, authority, directory, dashboardOwner: { actorId: owner.actorId, workspaceId: scope.workspaceId }, now: () => now,
    canDecideProject(scopeToCheck, handle) {
      expect(handle).toBe(db);
      expect(handle.inTransaction).toBe(true);
      return allowed && scopeToCheck.actorId === owner.actorId && scopeToCheck.workspaceId === scope.workspaceId
        && scopeToCheck.projectId === scope.projectId;
    },
    resolveApproval(scopeToCheck, handle) {
      expect(handle.inTransaction).toBe(true);
      reads++;
      return scopeToCheck.approvalId === input.team.approvalId ? { input, runtime: current } : undefined;
    },
  };
  const app = (credential: string = token, enable = true) => {
    const server = new Hono();
    const marker = registerDashboardAuth(server, credential);
    registerTeamCoordinatorApprovalRoutes(server, marker, enable ? config : undefined);
    return server;
  };
  const body = { projectId: scope.projectId, digest: teamApprovalDigest(input), mutationId: id(),
    expectedRevision: 0, decision: 'approve' };
  const path = (approvalId = input.team.approvalId) => `/api/team-coordinator/v1/approvals/${approvalId}/decide`;
  const post = (server: Hono, payload: unknown = body, options: { credential?: string; target?: string } = {}) =>
    server.request(options.target ?? path(), { method: 'POST',
      headers: { authorization: `Bearer ${options.credential ?? token}`, 'content-type': 'application/json' },
      body: typeof payload === 'string' ? payload : JSON.stringify(payload) });
  return { app, body, post, path, input, store, runtime, token,
    outbox: () => db.query('SELECT * FROM tc_outbox ORDER BY rowid').all(),
    deny: () => { allowed = false; }, reads: () => reads,
    setRuntime: (patch: Partial<TeamPolicyRuntime>) => { current = { ...runtime, ...patch }; } };
}

test('verified dashboard owner resolves exactly and idempotently without exposing content or scheduling effects', async () => {
  const f = fixture();
  const app = f.app();
  const pendingOutbox = f.outbox();
  const receipt = await f.post(app);
  expect(receipt.status).toBe(200);
  expect(receipt.headers.get('Cache-Control')).toBe('no-store');
  const result = { id: f.input.team.approvalId, state: 'approved', revision: 1, resolvedAt: now };
  expect(await receipt.json()).toEqual(result);
  expect(await (await f.post(f.app())).json()).toEqual(result);
  expect(f.store.readApproved(f.input, f.runtime)).toBeDefined();
  expect(f.outbox()).toEqual(pendingOutbox);
  expect((await f.post(app, { ...f.body, mutationId: id(), decision: 'reject' })).status).toBe(409);
});

test('disabled, missing owner credential and legacy tokenless dashboard fail without resolving approvals', async () => {
  const f = fixture();
  const disabled = await f.post(f.app(undefined, false));
  expect(disabled.status).toBe(503);
  expect(disabled.headers.get('Cache-Control')).toBe('no-store');
  expect((await f.post(f.app(''))).status).toBe(401);
  const unverified = await f.post(f.app(), f.body, { credential: id() });
  expect(unverified.status).toBe(401);
  expect(unverified.headers.get('Cache-Control')).toBe('no-store');
  expect(f.reads()).toBe(0);
  expect(f.store.readApproved(f.input, f.runtime)).toBeUndefined();
});

test('denied project, changed reviewed digest and absent receipt have the same generic denial', async () => {
  const f = fixture();
  const app = f.app();
  const missing = await f.post(app, f.body, { target: f.path(id()) });
  const staleView = await f.post(app, { ...f.body, digest: 'a'.repeat(64) });
  const other = await f.post(app, { ...f.body, projectId: id() });
  f.deny();
  const denied = await f.post(app);
  const response = await missing.json();
  for (const candidate of [staleView, other, denied]) {
    expect(candidate.status).toBe(404);
    expect(await candidate.json()).toEqual(response);
    expect(candidate.headers.get('Cache-Control')).toBe('no-store');
  }
  expect(f.reads()).toBe(2);
  expect(f.store.readApproved(f.input, f.runtime)).toBeUndefined();
});

test('closed bounded decision body never supplies owner, approval payload or policy runtime', async () => {
  const f = fixture();
  const app = f.app();
  for (const change of [{ actorId: id() }, { runtime: {} }, { text: 'edit' }, { expectedRevision: '0' },
    { decision: 'revoke' }, { mutationId: 'bad' }]) {
    expect((await f.post(app, { ...f.body, ...change })).status).toBe(400);
  }
  expect((await f.post(app, JSON.stringify(f.body) + ' '.repeat(1100))).status).toBe(400);
  expect((await f.post(app, JSON.stringify(f.body).replace('"decision":', '"decision":"reject","decision":'))).status).toBe(400);
  expect(f.reads()).toBe(0);
});

test('live human mode cannot approve; authenticated owner can reject without sending', async () => {
  const f = fixture();
  const app = f.app();
  f.setRuntime({ chatMode: 'human' });
  expect((await f.post(app)).status).toBe(404);
  const rejected = await f.post(app, { ...f.body, decision: 'reject' });
  expect(rejected.status).toBe(200);
  expect(await rejected.json()).toEqual({ id: f.input.team.approvalId, state: 'rejected', revision: 1, resolvedAt: now });
  expect(f.store.readApproved(f.input, f.runtime)).toBeUndefined();
});

test('normal dashboard session cookie uses the same verified owner marker', async () => {
  const f = fixture();
  const app = f.app();
  const login = await app.request('/api/auth/session', { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: f.token }) });
  const cookie = login.headers.get('set-cookie')?.split(';', 1)[0];
  expect(cookie).toBeDefined();
  const result = await app.request(f.path(), { method: 'POST',
    headers: { 'content-type': 'application/json', cookie: cookie ?? '' },
    body: JSON.stringify(f.body) });
  expect(result.status).toBe(200);
  expect(f.store.readApproved(f.input, f.runtime)).toBeDefined();
});
