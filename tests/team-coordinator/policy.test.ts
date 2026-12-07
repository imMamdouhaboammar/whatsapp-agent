import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ContactIdentityDirectory } from '../../src/identity/contact-directory';
import { TeamCoordinatorRepository } from '../../src/agent/team-coordinator/repository';
import { TeamPolicy, type TeamPolicyRequest, type TeamPolicyRuntime } from '../../src/agent/team-coordinator/policy';
import { TeamPolicyStore } from '../../src/agent/team-coordinator/policy-store';

const id = () => crypto.randomUUID();
const now = 1_800_000_000_000;
const scope = { workspaceId: id(), projectId: id(), objectiveId: id() };
const authority = { workspaceId: scope.workspaceId, ownerId: id(), coordinatorId: id(),
  brandId: 'test-brand', transportAccountId: id() };
const owner = { workspaceId: scope.workspaceId, actorId: authority.ownerId, role: 'owner' as const };
const coordinator = { workspaceId: scope.workspaceId, actorId: authority.coordinatorId, role: 'coordinator' as const };
const memberId = id();
const participant = { workspaceId: scope.workspaceId, actorId: memberId, role: 'participant' as const };
const jid = '15550100123@s.whatsapp.net';
const alias = '20260702@lid';
const consentSource = id();
const grantId = id();
const taskId = id();
const enrollment = { workspaceId: scope.workspaceId, projectId: scope.projectId, memberId,
  jid, intent: 'grant' as const, consentSource, expectedRevision: 0 };
const grant = { ...scope, grantId, expectedRevision: 0, memberIds: [memberId],
  actions: ['ask', 'request_handoff', 'record_claim', 'propose_change'] as const,
  purpose: 'quarterly-report', mode: 'autopilot' as const, maxActions: 3, startsAt: now - 1000, endsAt: now + 1000,
  policyRevision: 2, approvedInstructionIds: [id()] };
const request: TeamPolicyRequest = { ...scope, taskId, expectedTaskRevision: 0, memberId, enrollmentRevision: 1,
  grantId, grantRevision: 1, policyRevision: 2, action: 'ask', purpose: grant.purpose, expiresAt: now + 500 };
const runtime: TeamPolicyRuntime = { now, policyRevision: 2, projectMode: 'autopilot', chatMode: 'autopilot',
  usedActions: 0, paused: false, risk: 'standard',
  delivery: { transport: 'meta-cloud', transportAccountId: authority.transportAccountId, releaseApproved: true,
    recipientOptIn: true, humanEscalation: true, initiating: false, lastInboundAt: now - 1, approvedTemplate: false } };

function fixture(path = ':memory:') {
  const db = new Database(path);
  db.exec('PRAGMA foreign_keys = ON');
  let identityTime = now - 100;
  const directory = new ContactIdentityDirectory({ now: () => ++identityTime, verifyEvidence: () => true });
  const alreadySeeded = db.query("SELECT name FROM sqlite_master WHERE type='table' AND name='tc_tasks'").get() !== null;
  const tasks = new TeamCoordinatorRepository(db);
  const store = new TeamPolicyStore(db, authority, directory);
  if (!alreadySeeded) {
    tasks.createProject(scope.workspaceId, scope.projectId);
    tasks.createObjective(scope);
    const criterionId = id();
    tasks.commitTask({ kind: 'create', task: { ...scope, id: taskId, assigneeId: memberId, title: 'Synthetic task',
      dueAt: null, zone: 'UTC', state: 'proposed', health: 'unknown', revision: 0, criteriaIds: [criterionId] },
    criteria: [{ ...scope, id: criterionId, taskId, verification: 'reviewer_evidence', reviewerId: owner.actorId }],
    mutationId: id(), actorId: owner.actorId, occurredAt: now, outboxId: id() });
  }
  directory.observeAlias({ brandId: authority.brandId, jid });
  directory.observeAlias({ brandId: authority.brandId, jid: alias });
  const policy = new TeamPolicy(store, tasks, directory);
  return { db, directory, store, policy, tasks, close: () => { db.close(); directory.close(); } };
}

type Fixture = ReturnType<typeof fixture>;

function verify(f: Fixture) {
  return f.directory.verifyAliasRelationship({ brandId: authority.brandId, primaryJid: jid,
    relatedJid: alias, source: 'owner_verified', evidenceRef: consentSource });
}

const activeRequest = { ...request, expectedTaskRevision: 1 };

function assign(f: Fixture) {
  f.tasks.commitTask({ ...scope, kind: 'transition', taskId, command: { kind: 'assign', expectedRevision: 0 },
    mutationId: id(), actorId: owner.actorId, occurredAt: now, outboxId: id() });
}

function register(f: Fixture) {
  verify(f);
  f.store.recordEnrollment(owner, enrollment, now);
  f.store.issueGrant(owner, grant);
  assign(f);
}

describe('team coordinator authorization', () => {
  test('requires both verified directory identity and explicit owner enrollment', () => {
    const f = fixture();
    try {
      expect(() => f.store.recordEnrollment(owner, enrollment, now)).toThrow('verified direct identity');
      verify(f);
      expect(f.policy.evaluate(coordinator, request, runtime)).toMatchObject({ decision: 'deny' });
      expect(() => f.store.recordEnrollment(participant, enrollment, now)).toThrow('owner');
      f.store.recordEnrollment(owner, enrollment, now);
      f.store.issueGrant(owner, grant);
      expect(f.policy.evaluate(coordinator, request, runtime).decision).toBe('deny');
      assign(f);
      expect(f.policy.evaluate(coordinator, activeRequest, runtime)).toEqual({ decision: 'eligible', reason: 'granted' });
    } finally { f.close(); }
  });

  test('rejects changed scope, nonmember actions, wrong revisions and inactive grant windows', () => {
    const f = fixture();
    try {
      register(f);
      const denied: Partial<TeamPolicyRequest>[] = [
        { workspaceId: id() }, { projectId: id() }, { objectiveId: id() }, { taskId: id() },
        { memberId: id() }, { enrollmentRevision: 2 }, { grantRevision: 2 }, { policyRevision: 1 },
        { expectedTaskRevision: 0 }, { action: 'confirm_receipt' }, { purpose: 'another-purpose' }, { expiresAt: now }, { instructionIds: [id()] },
      ];
      for (const patch of denied) expect(f.policy.evaluate(coordinator, { ...activeRequest, ...patch }, runtime).decision).toBe('deny');
      expect(f.policy.evaluate(coordinator, activeRequest, { ...runtime, now: grant.startsAt - 1 }).decision).toBe('deny');
      expect(f.policy.evaluate(coordinator, { ...activeRequest, expiresAt: now + 2000 },
        { ...runtime, now: grant.endsAt }).decision).toBe('deny');
      expect(f.policy.evaluate(coordinator, activeRequest, { ...runtime, usedActions: grant.maxActions }).decision).toBe('deny');
      expect(f.policy.evaluate({ ...owner, actorId: id() }, activeRequest, runtime).decision).toBe('deny');
      expect(f.policy.evaluate(participant, activeRequest, runtime).decision).toBe('deny');
      expect(f.policy.evaluate(participant, { ...activeRequest, action: 'record_claim' }, runtime).decision).toBe('deny');
      const verifiedParticipant = { ...participant, binding: f.directory.bindRecipient({ brandId: authority.brandId, jid }) };
      expect(f.policy.evaluate(verifiedParticipant, { ...activeRequest, action: 'record_claim' }, runtime))
        .toEqual({ decision: 'allow_internal', reason: 'participant_scope' });
      expect(f.policy.evaluate(coordinator, { ...activeRequest, instructionIds: grant.approvedInstructionIds }, runtime).decision)
        .toBe('eligible');
      expect(f.db.query('SELECT count(*) AS n FROM tc_outbox').get()).toEqual({ n: 2 });
    } finally { f.close(); }
  });

  test('applies the most restrictive mode and forbids employment decisions', () => {
    const f = fixture();
    try {
      register(f);
      expect(f.policy.evaluate(coordinator, activeRequest, { ...runtime, projectMode: 'shadow' }).decision).toBe('shadow');
      expect(f.policy.evaluate(coordinator, activeRequest, { ...runtime, projectMode: 'copilot' }).decision).toBe('approval_required');
      expect(f.policy.evaluate(coordinator, activeRequest, { ...runtime, chatMode: 'copilot' }).decision).toBe('draft');
      expect(f.policy.evaluate(coordinator, activeRequest, { ...runtime, chatMode: 'human' }).decision).toBe('deny');
      expect(f.policy.evaluate(coordinator, activeRequest, { ...runtime, paused: true }).decision).toBe('deny');
      expect(f.policy.evaluate(coordinator, activeRequest, { ...runtime, risk: 'sensitive' }).decision).toBe('approval_required');
      const sensitive = { ...runtime, risk: 'sensitive' as const };
      expect(f.policy.evaluate(coordinator, activeRequest, { ...sensitive, chatMode: 'human' }).decision).toBe('deny');
      expect(f.policy.evaluate(coordinator, activeRequest, { ...sensitive, projectMode: 'shadow' }).decision).toBe('shadow');
      expect(f.policy.evaluate(coordinator, activeRequest, { ...sensitive, chatMode: 'copilot' }).decision).toBe('draft');
      expect(f.policy.evaluate(coordinator, activeRequest,
        { ...sensitive, delivery: { ...runtime.delivery, transport: 'baileys' } }).decision).toBe('deny');
      expect(f.policy.evaluate(coordinator, activeRequest, { ...runtime, risk: 'employment' }).decision).toBe('deny');
      expect(f.policy.evaluate(coordinator, { ...activeRequest, action: 'propose_change' }, runtime).decision).toBe('approval_required');
    } finally { f.close(); }
  });

  test('requires eligible Meta release, account, opt-in, escalation and templates when applicable', () => {
    const f = fixture();
    try {
      register(f);
      const denied: Partial<TeamPolicyRuntime['delivery']>[] = [
        { transport: 'baileys' }, { releaseApproved: false }, { recipientOptIn: false },
        { humanEscalation: false }, { transportAccountId: id() }, { initiating: true },
        { lastInboundAt: now - 24 * 3600 * 1000 },
      ];
      for (const patch of denied) {
        expect(f.policy.evaluate(coordinator, activeRequest, { ...runtime, delivery: { ...runtime.delivery, ...patch } }).decision).toBe('deny');
      }
      expect(f.policy.evaluate(coordinator, activeRequest,
        { ...runtime, delivery: { ...runtime.delivery, initiating: true, approvedTemplate: true } }).decision).toBe('eligible');
    } finally { f.close(); }
  });

  test('requires live identity binding and independently rechecks consent or grant revocation', () => {
    const f = fixture();
    try {
      register(f);
      const newerAlias = '20260703@lid';
      f.directory.observeAlias({ brandId: authority.brandId, jid: newerAlias });
      f.directory.verifyAliasRelationship({ brandId: authority.brandId, primaryJid: jid,
        relatedJid: newerAlias, source: 'owner_verified', evidenceRef: id() });
      expect(f.policy.evaluate(coordinator, activeRequest, runtime).decision).toBe('deny');
      f.store.recordEnrollment(owner, { ...enrollment, expectedRevision: 1 }, now);
      expect(f.policy.evaluate(coordinator, { ...activeRequest, enrollmentRevision: 2 }, runtime).decision).toBe('eligible');
      f.store.recordEnrollment(owner, { ...enrollment, intent: 'revoke', expectedRevision: 2 }, now);
      expect(f.policy.evaluate(coordinator, { ...activeRequest, enrollmentRevision: 3 }, runtime).decision).toBe('deny');
      expect(() => f.store.recordEnrollment(owner, { ...enrollment, expectedRevision: 3 }, now))
        .toThrow('fresh consent');
      f.store.recordEnrollment(owner, { ...enrollment, consentSource: id(), expectedRevision: 3 }, now);
      expect(f.store.readGrant(scope, grantId)).toMatchObject({ revision: 1, revokedAt: null });
      expect(f.policy.evaluate(coordinator, { ...activeRequest, enrollmentRevision: 4 }, runtime).decision).toBe('deny');
      f.store.issueGrant(owner, { ...grant, expectedRevision: 1 });
      expect(f.policy.evaluate(coordinator,
        { ...activeRequest, enrollmentRevision: 4, grantRevision: 2 }, runtime).decision).toBe('eligible');
      f.store.revokeGrant(owner, scope, grantId, 2, now);
      expect(f.policy.evaluate(coordinator, { ...activeRequest, enrollmentRevision: 4, grantRevision: 2 }, runtime).decision).toBe('deny');
      expect(f.store.readGrant(scope, grantId)).toMatchObject({ revision: 3, revokedAt: now });
    } finally { f.close(); }
  });

  test('requires new consent and a fresh grant before binding a different verified contact', () => {
    const f = fixture();
    try {
      register(f);
      const otherJid = '15550100124@s.whatsapp.net';
      const otherAlias = '20260704@lid';
      f.directory.observeAlias({ brandId: authority.brandId, jid: otherJid });
      f.directory.observeAlias({ brandId: authority.brandId, jid: otherAlias });
      f.directory.verifyAliasRelationship({ brandId: authority.brandId, primaryJid: otherJid, relatedJid: otherAlias,
        source: 'owner_verified', evidenceRef: id() });

      expect(() => f.store.recordEnrollment(owner, { ...enrollment, jid: otherJid, expectedRevision: 1 }, now))
        .toThrow('fresh consent');
      expect(f.store.readEnrollment(scope, memberId)).toMatchObject({ revision: 1, binding: { jid } });
      f.store.recordEnrollment(owner,
        { ...enrollment, jid: otherJid, expectedRevision: 1, consentSource: id() }, now);
      expect(f.policy.evaluate(coordinator, { ...activeRequest, enrollmentRevision: 2 }, runtime).decision).toBe('deny');
      f.store.issueGrant(owner, { ...grant, expectedRevision: 1 });
      expect(f.policy.evaluate(coordinator,
        { ...activeRequest, enrollmentRevision: 2, grantRevision: 2 }, runtime).decision).toBe('eligible');
    } finally { f.close(); }
  });

  test('persists versioned enrollment and grant without allowing stale writes after reopening', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wa-tc-policy-'));
    const path = join(dir, 'test.sqlite3');
    try {
      const first = fixture(path);
      try { register(first); } finally { first.close(); }
      const second = fixture(path);
      try {
        expect(second.store.readEnrollment(scope, memberId)).toMatchObject({ revision: 1, active: true, consentSource });
        expect(second.store.readGrant(scope, grantId)).toMatchObject({ revision: 1, memberIds: [memberId], actions: [...grant.actions] });
        expect(second.store.readGrant({ ...scope, projectId: id() }, grantId)).toBeNull();
        expect(() => second.store.issueGrant(owner, grant)).toThrow('revision conflict');
      } finally { second.close(); }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

test('grant issuance fails closed on stale identity and changed transport account', () => {
  const f = fixture();
  try {
    register(f);
    const changed = new TeamPolicyStore(f.db, {...authority, transportAccountId:id()}, f.directory);
    expect(() => changed.issueGrant(owner, {...grant, expectedRevision:1})).toThrow('current verified enrollment');
    const newerAlias='20260709@lid';
    f.directory.observeAlias({brandId:authority.brandId,jid:newerAlias});
    f.directory.verifyAliasRelationship({brandId:authority.brandId,primaryJid:jid,relatedJid:newerAlias,source:'owner_verified',evidenceRef:id()});
    expect(() => f.store.issueGrant(owner, {...grant,expectedRevision:1})).toThrow('current verified enrollment');
    expect(f.store.readGrant(scope,grantId)?.revision).toBe(1);
  } finally {f.close();}
});
