import { Database } from 'bun:sqlite';
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TeamApprovalStore } from '../../src/agent/team-coordinator/approval-store';
import { type TeamTextInput } from '../../src/agent/team-coordinator/delivery';
import { type TeamPolicyRuntime } from '../../src/agent/team-coordinator/policy';
import { TeamPolicyStore } from '../../src/agent/team-coordinator/policy-store';
import { TeamCoordinatorRepository } from '../../src/agent/team-coordinator/repository';
import { ContactIdentityDirectory } from '../../src/identity/contact-directory';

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
  const decision = { mutationId: id(), expectedRevision: 0, decision: 'approve' as const };
  return { input, runtime, context, store, owner, coordinator, decision, propose, scope, grants, tasks,
    restart: () => { db.close(); handles.delete(db); return new TeamApprovalStore(open(), authority, directory); } };
}

test('stores one exact owner approval, idempotent across connection reopen', () => {
  const f = fixture();
  expect(f.propose()).toMatchObject({ state: 'pending', revision: 0 });
  expect(f.propose()).toMatchObject({ state: 'pending', revision: 0 });
  expect(f.store.readApproved(f.input, f.runtime)).toBeUndefined();
  const resolution = f.store.decide(f.owner, f.input, f.decision, f.runtime);
  expect(resolution).toMatchObject({ state: 'approved', revision: 1, resolvedBy: f.owner.actorId });
  const restarted = f.restart();
  expect(restarted.decide(f.owner, f.input, f.decision, f.runtime)).toEqual(resolution);
  expect(restarted.readApproved(f.input, f.runtime)).toMatchObject({ digest: resolution.digest });
  expect(() => restarted.decide(f.owner, f.input, { ...f.decision, mutationId: id(), decision: 'reject' }, f.runtime))
    .toThrow('conflict');
});

test('rejects changed action, authority, scope and revisions; a rejection cannot authorize', () => {
  const f = fixture();
  f.propose();
  expect(() => f.store.decide(f.coordinator, f.input, f.decision, f.runtime)).toThrow('owner');
  const altered: TeamTextInput[] = [
    { ...f.input, text: 'Different content' },
    { ...f.input, policyRevision: 3 },
    { ...f.input, replyToMessageId: 'other-reply' },
    { ...f.input, recipientBinding: { ...f.input.recipientBinding, identityVersion: 99 } },
  ];
  for (const field of ['projectId', 'workspaceId', 'objectiveId', 'taskId']) {
    altered.push({ ...f.input, team: { ...f.input.team, [field]: id() } });
  }
  for (const field of ['grantRevision', 'consentGeneration', 'taskRevision']) {
    altered.push({ ...f.input, team: { ...f.input.team, [field]: 30 } });
  }
  for (const input of altered) {
    expect(() => f.store.decide(f.owner, input, f.decision, f.runtime)).toThrow();
    expect(f.store.readApproved(input, f.runtime)).toBeUndefined();
  }
  const rejected = f.store.decide(f.owner, f.input, { ...f.decision, decision: 'reject' }, f.runtime);
  expect(rejected.state).toBe('rejected');
  expect(f.store.readApproved(f.input, f.runtime)).toBeUndefined();
  expect(() => f.store.decide(f.owner, f.input, f.decision, f.runtime)).toThrow('conflict');
});

test('rechecks live human override and expiry; owner can revoke by CAS', () => {
  const f = fixture();
  f.propose();
  expect(() => f.store.decide(f.owner, f.input, f.decision, { ...f.runtime, chatMode: 'human' })).toThrow('unavailable');
  f.store.decide(f.owner, f.input, f.decision, f.runtime);
  for (const runtime of [{ ...f.runtime, now: f.input.expiresAt }, { ...f.runtime, chatMode: 'human' as const },
    { ...f.runtime, policyRevision: 3 }, { ...f.runtime, paused: true }]) {
    expect(f.store.readApproved(f.input, runtime)).toBeUndefined();
  }
  expect(() => f.store.revoke(f.owner, f.input, 0, now + 1)).toThrow('conflict');
  const revoked = f.store.revoke(f.owner, f.input, 1, now + 1);
  expect(revoked).toMatchObject({ state: 'revoked', revision: 2, resolvedBy: f.owner.actorId });
  expect(f.store.revoke(f.owner, f.input, 1, now + 2)).toEqual(revoked);
  expect(f.restart().readApproved(f.input, { ...f.runtime, now: now + 2 })).toBeUndefined();
});

test('cannot approve once expired or when live grant is revoked', () => {
  const f = fixture();
  f.propose();
  expect(() => f.store.decide(f.owner, f.input, f.decision, { ...f.runtime, now: f.input.expiresAt })).toThrow('unavailable');
  f.grants.revokeGrant(f.owner, f.scope, f.input.team.grantId, 1, now + 100);
  expect(() => f.store.decide(f.owner, f.input, f.decision, { ...f.runtime, now: now + 100 })).toThrow('unavailable');
});

test('new content for the same action invalidates prior approval, and a stale proposal cannot resolve', () => {
  const f = fixture();
  f.propose();
  f.store.decide(f.owner, f.input, f.decision, f.runtime);
  const newInput = { ...f.input, text: 'Edited exact content', sourceRevision: f.input.sourceRevision + 1,
    team: { ...f.input.team, approvalId: id() } };
  expect(f.store.propose(f.coordinator, newInput, f.context, f.runtime)).toMatchObject({ state: 'pending' });
  expect(f.store.readApproved(f.input, f.runtime)).toBeUndefined();
  expect(f.store.readApproved(newInput, f.runtime)).toBeUndefined();
  expect(() => f.store.propose(f.coordinator, { ...f.input, sourceRevision: 0, team: { ...f.input.team, approvalId: id() } },
    f.context, f.runtime)).toThrow('conflict');
  expect(f.store.decide(f.owner, newInput, { ...f.decision, mutationId: id() }, f.runtime).state).toBe('approved');
  expect(f.store.readApproved(newInput, f.runtime)).toBeDefined();
  const supersededPending = { ...newInput, sourceRevision: 3, team: { ...newInput.team, approvalId: id() } };
  const newest = { ...supersededPending, sourceRevision: 4, team: { ...newInput.team, approvalId: id() } };
  f.store.propose(f.coordinator, supersededPending, f.context, f.runtime);
  f.store.propose(f.coordinator, newest, f.context, f.runtime);
  expect(() => f.store.decide(f.owner, supersededPending, { ...f.decision, mutationId: id() }, f.runtime))
    .toThrow('unavailable');
});

test('durable evidence cannot authorize after a real task revision changes', () => {
  const f = fixture();
  f.propose();
  f.store.decide(f.owner, f.input, f.decision, f.runtime);
  f.tasks.commitTask({ ...f.scope, kind: 'transition', taskId: f.input.team.taskId,
    command: { kind: 'start', expectedRevision: f.input.team.taskRevision },
    mutationId: id(), actorId: f.owner.actorId, occurredAt: now + 1, outboxId: id() });
  expect(f.store.readApproved(f.input, { ...f.runtime, now: now + 1 })).toBeUndefined();
});

test('proposal cannot outlive the task deadline or enter human-only mode', () => {
  const f = fixture();
  expect(() => f.store.propose(f.coordinator, { ...f.input, expiresAt: now + 90_001 }, f.context, f.runtime))
    .toThrow('unavailable');
  expect(() => f.store.propose(f.coordinator, f.input, f.context, { ...f.runtime, chatMode: 'human' }))
    .toThrow('unavailable');
  expect(() => f.store.propose(f.owner, f.input, f.context, f.runtime)).toThrow('unavailable');
  expect(f.propose().state).toBe('pending');
});
