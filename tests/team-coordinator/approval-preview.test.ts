import { Database } from 'bun:sqlite';
import { afterEach, expect, test } from 'bun:test';
import { TeamApprovalStore } from '../../src/agent/team-coordinator/approval-store';
import { teamApprovalDigest, type TeamTextInput } from '../../src/agent/team-coordinator/delivery';
import { type TeamPolicyRuntime } from '../../src/agent/team-coordinator/policy';
import { TeamPolicyStore } from '../../src/agent/team-coordinator/policy-store';
import { TeamCoordinatorRepository } from '../../src/agent/team-coordinator/repository';
import { ContactIdentityDirectory } from '../../src/identity/contact-directory';

import { Hono } from 'hono';
import { registerDashboardAuth } from '../../src/server/dashboard-auth';
import { registerTeamCoordinatorApprovalPreviewRoutes, type TeamCoordinatorApprovalPreviewRoutes } from '../../src/server/team-coordinator-approval-preview-routes';

const id = () => crypto.randomUUID();
const now = 1_800_000_000_000;
const jid = '15550100123@s.whatsapp.net';
const cleanup: (() => void)[] = [];
afterEach(() => { for (const close of cleanup.splice(0).toReversed()) close(); });

function fixture(replyToMessageId?: string) {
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
  const db = new Database(':memory:');
  cleanup.push(() => db.close());
  db.exec('PRAGMA foreign_keys = ON');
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
    actionKind: 'text', replyToMessageId, chatId: jid, text: '  محتوى للمراجعة\nSynthetic only  ', expiresAt: now + 60_000,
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
  store.propose(coordinator, input, context, runtime);
  const token = id();
  let allowed = true;
  let resolves = 0;
  let current = runtime;
  let candidate = input;
  let time = now;
  const config: TeamCoordinatorApprovalPreviewRoutes = {
    store, dashboardOwner: owner, now: () => time,
    canReadProject(project, handle) {
      expect(handle).toBe(db);
      expect(handle.inTransaction).toBe(true);
      return allowed && project.actorId === owner.actorId && project.workspaceId === scope.workspaceId
        && project.projectId === scope.projectId;
    },
    resolveApproval(approval, handle) {
      expect(handle).toBe(db);
      expect(handle.inTransaction).toBe(true);
      resolves++;
      return approval.approvalId === input.team.approvalId ? { input: candidate, runtime: current } : undefined;
    },
  };
  const app = (credential: string = token, configuration: TeamCoordinatorApprovalPreviewRoutes | null = config) => {
    const server = new Hono();
    const marker = registerDashboardAuth(server, credential);
    registerTeamCoordinatorApprovalPreviewRoutes(server, marker, configuration ?? undefined);
    return server;
  };
  const path = (approvalId = input.team.approvalId, projectId = scope.projectId) =>
    `/api/team-coordinator/v1/approvals/${approvalId}?projectId=${projectId}`;
  const get = (server: Hono = app(), target = path()) => server.request(target, { headers: { authorization: `Bearer ${token}` } });
  return { app, get, path, input, config,
    snapshot: () => ({
      changes: db.query('SELECT total_changes() AS count').get(),
      outbox: db.query('SELECT * FROM tc_outbox ORDER BY rowid').all(),
      approvals: db.query('SELECT * FROM tc_approvals ORDER BY rowid').all(),
    }),
    deny: () => { allowed = false; }, resolves: () => resolves,
    replace: () => store.propose(coordinator, { ...input, sourceRevision: 2, team: { ...input.team, approvalId: id() } }, context, runtime),
    decide: () => store.decide(owner, input, { mutationId: id(), expectedRevision: 0, decision: 'approve' }, runtime),
    revoke: () => store.revoke(owner, input, 1, now),
    withdraw: () => grants.recordEnrollment(owner, { ...scope, memberId, jid, intent: 'revoke',
      consentSource: id(), expectedRevision: 1 }, now),
    setCandidate: (patch: Partial<TeamTextInput>) => { candidate = { ...input, ...patch }; },
    setRuntime: (patch: Partial<TeamPolicyRuntime>) => { current = { ...runtime, ...patch }; },
    expire: () => { time = input.expiresAt; },
  };
}

test('preview returns only exact bytes and verified opaque recipient of a pending proposal, without writes', async () => {
  const f = fixture();
  const before = f.snapshot();
  const res = await f.get();
  expect(res.status).toBe(200);
  expect(res.headers.get('Cache-Control')).toBe('no-store');
  expect(await res.json()).toEqual({
    id: f.input.team.approvalId, revision: 0, digest: teamApprovalDigest(f.input), expiresAt: f.input.expiresAt,
    recipientMemberId: f.input.team.memberId, text: f.input.text,
  });
  expect(f.snapshot()).toEqual(before);
});

test('disabled, tokenless, and mismatched mapped owner cannot resolve a proposal', async () => {
  const f = fixture();
  expect((await f.get(f.app(undefined, null))).status).toBe(503);
  expect((await f.get(f.app(''))).status).toBe(401);
  const foreign = { ...f.config, dashboardOwner: { ...f.config.dashboardOwner, actorId: id() } };
  expect((await f.get(f.app(undefined, foreign))).status).toBe(404);
  expect(f.resolves()).toBe(0);
});

test('renders the same generic missing response for wrong scope, changed bytes, and denied project', async () => {
  const f = fixture();
  const missing = await f.get(undefined, f.path(id()));
  expect(missing.status).toBe(404);
  const body: unknown = await missing.json();
  const otherProject = await f.get(undefined, f.path(f.input.team.approvalId, id()));
  f.setCandidate({ text: f.input.text.trim() });
  const edited = await f.get();
  f.setCandidate({ team: { ...f.input.team, projectId: id() } });
  const scopeMismatch = await f.get();
  f.deny();
  const denied = await f.get();
  for (const res of [otherProject, edited, scopeMismatch, denied]) {
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual(body);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
  }
});

test('rejects unknown/duplicate query fields and never takes a proposal from the caller', async () => {
  const f = fixture();
  for (const query of ['&text=other', `&projectId=${id()}`, '&x=' + 'a'.repeat(512)]) {
    expect((await f.get(undefined, f.path() + query)).status).toBe(400);
  }
  expect(f.resolves()).toBe(0);
});

test('denies proposals no longer pending, current, consented or policy-eligible', async () => {
  const changes: ((scenario: ReturnType<typeof fixture>) => unknown)[] = [f => f.decide(), f => { f.decide(); f.revoke(); },
    f => f.replace(), f => f.withdraw(), f => f.expire(), f => f.setRuntime({ chatMode: 'human' }),
    f => f.setRuntime({ policyRevision: 3 })];
  for (const change of changes) {
    const f = fixture();
    change(f);
    const before = f.snapshot();
    expect((await f.get()).status).toBe(404);
    expect(f.snapshot()).toEqual(before);
  }
});

test('keeps still-pending quoted outbound text out of preview without changing decisions', async () => {
  const f = fixture('synthetic-quoted-id');
  const before = f.snapshot();
  const res = await f.get();
  expect(res.status).toBe(404);
  expect(await res.json()).toEqual({ error: 'TEAM_APPROVAL_NOT_FOUND' });
  expect(f.snapshot()).toEqual(before);
  expect(f.decide().state).toBe('approved');
});
