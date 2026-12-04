import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Criterion, EvidenceRef } from '../../src/agent/team-coordinator/contracts';
import { DependencyStore } from '../../src/agent/team-coordinator/dependency';
import { TeamPolicyStore, type TeamPrincipal } from '../../src/agent/team-coordinator/policy-store';
import type { TaskCommand } from '../../src/agent/team-coordinator/reducer';
import { TeamCoordinatorRepository } from '../../src/agent/team-coordinator/repository';
import { ContactIdentityDirectory } from '../../src/identity/contact-directory';

const id = () => crypto.randomUUID();
const baseTime = 1_800_000_000_000;
const scope = { workspaceId: id(), projectId: id(), objectiveId: id() };
const authority = { workspaceId: scope.workspaceId, ownerId: id(), coordinatorId: id(),
  brandId: 'dependency-fixture', transportAccountId: id() };
const owner = { workspaceId: scope.workspaceId, actorId: authority.ownerId, role: 'owner' as const };
const upstreamMember = id();
const downstreamMember = id();
const upstreamTaskId = id();
const downstreamTaskId = id();
const independentTaskId = id();
const requiredArtifactId = id();
const grantId = id();
const upstreamCriterion = (): Criterion => ({
  ...scope, id: id(), taskId: upstreamTaskId, verification: 'reviewer_evidence', reviewerId: owner.actorId,
});
const criteria: [Criterion, Criterion] = [upstreamCriterion(), upstreamCriterion()];

function open(path = ':memory:'): Database {
  const db = new Database(path);
  db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 0;');
  return db;
}

function connect(db: Database, directory: ContactIdentityDirectory, clock = () => baseTime + 21) {
  const tasks = new TeamCoordinatorRepository(db);
  const policy = new TeamPolicyStore(db, authority, directory);
  return { tasks, policy, dependencies: new DependencyStore(db, authority, directory, () => 7, clock) };
}

function fixture(path = ':memory:') {
  const db = open(path);
  const directory = new ContactIdentityDirectory({ now: () => baseTime, verifyEvidence: () => true });
  let now = baseTime + 21;
  const { tasks, policy, dependencies } = connect(db, directory, () => now);
  tasks.createProject(scope.workspaceId, scope.projectId);
  tasks.createObjective(scope);
  const enroll = (memberId: string, jid: string, alias: string): TeamPrincipal => {
    directory.observeAlias({ brandId: authority.brandId, jid });
    directory.observeAlias({ brandId: authority.brandId, jid: alias });
    directory.verifyAliasRelationship({ brandId: authority.brandId, primaryJid: jid, relatedJid: alias,
      source: 'owner_verified', evidenceRef: id() });
    policy.recordEnrollment(owner, { ...scope, memberId, jid, intent: 'grant', consentSource: id(), expectedRevision: 0 }, baseTime);
    return { workspaceId: scope.workspaceId, actorId: memberId, role: 'participant',
      binding: directory.bindRecipient({ brandId: authority.brandId, jid }) };
  };
  const upstream = enroll(upstreamMember, '15550100231@s.whatsapp.net', '20260711@lid');
  const downstream = enroll(downstreamMember, '15550100232@s.whatsapp.net', '20260712@lid');
  policy.issueGrant(owner, { ...scope, grantId, expectedRevision: 0, memberIds: [upstreamMember, downstreamMember],
    actions: ['request_handoff'], purpose: 'synthetic-handoff', mode: 'shadow', maxActions: 10,
    startsAt: baseTime - 1, endsAt: baseTime + 10_000, policyRevision: 7, approvedInstructionIds: [] });
  const metadata = (actorId = owner.actorId) => ({ actorId, occurredAt: baseTime, mutationId: id(), outboxId: id() });
  const transition = (taskId: string, command: TaskCommand, actorId = owner.actorId) => tasks.commitTask({
    ...scope, ...metadata(actorId), kind: 'transition', taskId, command,
  });
  const makeTask = (taskId: string, assigneeId: string, taskCriteria: Criterion[]) => {
    tasks.commitTask({ ...metadata(), kind: 'create', criteria: taskCriteria,
      task: { ...scope, id: taskId, assigneeId, title: 'Synthetic handoff task', dueAt: null, zone: 'UTC',
        state: 'proposed', health: 'blocked', revision: 0, criteriaIds: taskCriteria.map(item => item.id) } });
    transition(taskId, { kind: 'assign', expectedRevision: 0 });
    transition(taskId, { kind: 'start', expectedRevision: 1 });
  };
  makeTask(upstreamTaskId, upstreamMember, criteria);
  const downstreamCriterion: Criterion = { ...criteria[0], id: id(), taskId: downstreamTaskId };
  makeTask(downstreamTaskId, downstreamMember, [downstreamCriterion]);
  makeTask(independentTaskId, downstreamMember, [{ ...criteria[0], id: id(), taskId: independentTaskId }]);

  const evidence = (taskId: string, actorId: string, kind: EvidenceRef['kind'], sourceId: string): EvidenceRef => ({
    workspaceId: scope.workspaceId, projectId: scope.projectId, taskId, id: id(), authorId: actorId, kind,
    sourceId, observedAt: baseTime + 10, recordedAt: baseTime + 11, excerptHash: 'a'.repeat(64),
  });
  const partial = evidence(upstreamTaskId, upstreamMember, 'artifact', requiredArtifactId);
  const complete = { ...evidence(upstreamTaskId, upstreamMember, 'artifact', requiredArtifactId), excerptHash: 'b'.repeat(64) };
  transition(upstreamTaskId, { kind: 'submit', expectedRevision: 2,
    claim: evidence(upstreamTaskId, upstreamMember, 'participant_claim', 'synthetic-claim') }, upstreamMember);
  transition(upstreamTaskId, { kind: 'complete', expectedRevision: 3, reviewerId: owner.actorId,
    checks: [{ criterion: criteria[0], evidence: partial }, { criterion: criteria[1], evidence: complete }] });

  const acknowledge = (artifact: EvidenceRef) => {
    const receipt = evidence(downstreamTaskId, downstreamMember, 'participant_claim', artifact.id);
    transition(downstreamTaskId, { kind: 'submit', expectedRevision: 2, claim: receipt }, downstreamMember);
    return receipt;
  };
  const downstreamProof = evidence(downstreamTaskId, owner.actorId, 'artifact', 'synthetic-downstream-proof');
  const completeDownstream = () => transition(downstreamTaskId, { kind: 'complete', expectedRevision: 3,
    reviewerId: owner.actorId, checks: [{ criterion: downstreamCriterion, evidence: downstreamProof }] });
  return { db, directory, tasks, policy, dependencies, upstream, downstream, partial, complete, acknowledge,
    downstreamProof, completeDownstream, setClock: (value: number) => { now = value; }, close: () => { db.close(); directory.close(); } };
}

function request(upstreamTask = upstreamTaskId, downstreamTask = downstreamTaskId) {
  return { ...scope, dependencyId: id(), upstreamTaskId: upstreamTask, downstreamTaskId: downstreamTask,
    requiredArtifactId, grantId, grantRevision: 1, policyRevision: 7, mutationId: id(), occurredAt: baseTime + 20 };
}

describe('durable dependency handoffs', () => {
  test('rejects cycle atomically on overlapping connections and exposes no cross-project edge', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wa-tc-dependencies-'));
    const path = join(dir, 'test.sqlite3');
    const f = fixture(path);
    try {
      using contender = open(path);
      const competing = connect(contender, f.directory).dependencies;
      const first = request(upstreamTaskId, downstreamTaskId);
      const second = request(downstreamTaskId, independentTaskId);
      const reverse = request(independentTaskId, upstreamTaskId);
      const overlap = f.db.transaction(() => {
        f.dependencies.request(owner, first);
        f.dependencies.request(owner, second);
        expect(() => competing.request(owner, reverse)).toThrow('locked');
      });
      overlap.immediate();
      expect(() => competing.request(owner, reverse)).toThrow('cycle');
      expect(competing.read(owner, { ...scope, projectId: id() }, first.dependencyId)).toBeNull();
      expect(competing.read(owner, scope, reverse.dependencyId)).toBeNull();
      expect(contender.query('SELECT count(*) AS n FROM tc_dependencies').get()).toEqual({ n: 2 });
      expect(contender.query('SELECT count(*) AS n FROM tc_dependency_events').get()).toEqual({ n: 2 });
    } finally { f.close(); rmSync(dir, { recursive: true, force: true }); }
  });

  test('requires exact role, durable scoped provenance, current grants and idempotent inputs', () => {
    const f = fixture();
    try {
      const edge = request();
      const originalOutbox = f.db.query('SELECT count(*) AS n FROM tc_outbox').get();
      expect(() => f.dependencies.request(f.upstream, edge)).toThrow('owner');
      expect(() => f.dependencies.request(owner, { ...edge, grantRevision: 2 })).toThrow('grant');
      expect(f.dependencies.request(owner, edge)).toMatchObject({ status: 'committed', dependency: { state: 'requested', revision: 0 } });
      expect(f.dependencies.request(owner, edge)).toMatchObject({ status: 'replayed' });
      expect(() => f.dependencies.request(owner, { ...edge, requiredArtifactId: id() })).toThrow('mutation conflict');
      expect(() => f.dependencies.request(owner, { ...edge, dependencyId: id(), mutationId: id() })).toThrow('edge');
      const offer = { ...scope, dependencyId: edge.dependencyId, kind: 'offer' as const, completeness: 'complete' as const,
        evidenceId: f.complete.id, expectedRevision: 0, mutationId: id(), occurredAt: baseTime + 21 };
      expect(() => f.dependencies.advance(f.downstream, offer)).toThrow('endpoint');
      expect(() => f.dependencies.advance(f.upstream, { ...offer, evidenceId: id() })).toThrow('evidence');
      f.policy.revokeGrant(owner, scope, grantId, 1, baseTime + 21);
      expect(() => f.dependencies.advance(f.upstream, offer)).toThrow('grant');
      expect(f.dependencies.read(owner, scope, edge.dependencyId)).toMatchObject({ state: 'requested', revision: 0 });
      expect(f.db.query('SELECT count(*) AS n FROM tc_outbox').get()).toEqual(originalOutbox);
    } finally { f.close(); }
  });

  test('retains partial downstream receipt and does not unblock or change the task', () => {
    const f = fixture();
    try {
      const edge = request();
      f.dependencies.request(owner, edge);
      const step = { ...scope, dependencyId: edge.dependencyId, occurredAt: baseTime + 21 };
      f.dependencies.advance(f.upstream, { ...step, kind: 'offer', completeness: 'partial',
        evidenceId: f.partial.id, expectedRevision: 0, mutationId: id() });
      const receipt = f.acknowledge(f.partial);
      f.dependencies.advance(f.downstream, { ...step, kind: 'receive', artifactEvidenceId: f.partial.id,
        evidenceId: receipt.id, expectedRevision: 1, mutationId: id() });
      expect(() => f.dependencies.advance(owner, { ...step, kind: 'verify', artifactEvidenceId: f.partial.id,
        receiptEvidenceId: receipt.id, expectedRevision: 2, mutationId: id() })).toThrow('complete handoff');
      expect(f.dependencies.read(f.downstream, scope, edge.dependencyId)).toMatchObject({ state: 'received',
        completeness: 'partial', blocking: true, receiptEvidenceId: receipt.id });
      const outboxBefore = f.db.query('SELECT count(*) AS n FROM tc_outbox').get();
      expect(() => f.completeDownstream()).toThrow('Unverified dependency');
      expect(f.tasks.getEvidence(scope, downstreamTaskId, f.downstreamProof.id)).toBeNull();
      expect(f.db.query('SELECT count(*) AS n FROM tc_outbox').get()).toEqual(outboxBefore);
      expect(f.tasks.getTask(scope, downstreamTaskId)).toMatchObject({ health: 'blocked', state: 'submitted' });
      f.dependencies.advance(f.upstream, { ...step, kind: 'offer', completeness: 'complete',
        evidenceId: f.complete.id, expectedRevision: 2, mutationId: id() });
      expect(f.dependencies.read(owner, scope, edge.dependencyId)).toMatchObject({ state: 'available',
        completeness: 'complete', blocking: true, receiptEvidenceId: null });
    } finally { f.close(); }
  });

  test('does not use a historical command timestamp to bypass current grant expiry', () => {
    const f = fixture();
    try {
      const edge = request();
      f.dependencies.request(owner, edge);
      const offer = { ...scope, dependencyId: edge.dependencyId, kind: 'offer' as const, completeness: 'complete' as const,
        evidenceId: f.complete.id, expectedRevision: 0, mutationId: id(), occurredAt: baseTime + 21 };
      f.dependencies.advance(f.upstream, offer);
      f.setClock(baseTime + 10_001);
      expect(() => f.dependencies.advance(f.upstream, offer)).toThrow('grant');
      expect(f.dependencies.read(f.upstream, scope, edge.dependencyId)).toBeNull();
      expect(f.dependencies.read(owner, scope, edge.dependencyId)).toMatchObject({ state: 'available', revision: 1 });
    } finally { f.close(); }
  });

  test('unblocks only the verified edge, preserving evidence, review history, and explicit reopen', () => {
    const f = fixture();
    try {
      const edge = request();
      f.dependencies.request(owner, edge);
      const step = { ...scope, dependencyId: edge.dependencyId, occurredAt: baseTime + 21 };
      f.dependencies.advance(f.upstream, { ...step, kind: 'offer', completeness: 'complete',
        evidenceId: f.complete.id, expectedRevision: 0, mutationId: id() });
      const receipt = f.acknowledge(f.complete);
      const receive = { ...step, kind: 'receive' as const, artifactEvidenceId: f.complete.id,
        evidenceId: receipt.id, expectedRevision: 1, mutationId: id() };
      expect(() => f.dependencies.advance(f.downstream, { ...receive, artifactEvidenceId: f.partial.id })).toThrow('artifact');
      f.dependencies.advance(f.downstream, receive);
      const verify = { ...step, kind: 'verify' as const, artifactEvidenceId: f.complete.id,
        receiptEvidenceId: receipt.id, expectedRevision: 2, mutationId: id() };
      expect(() => f.dependencies.advance(f.downstream, verify)).toThrow('owner');
      expect(() => f.dependencies.advance(owner, { ...verify, expectedRevision: 1 })).toThrow('revision');
      expect(f.dependencies.advance(owner, verify)).toMatchObject({ status: 'committed',
        dependency: { state: 'verified', blocking: false, artifactEvidenceId: f.complete.id, receiptEvidenceId: receipt.id } });
      expect(f.tasks.getTask(scope, downstreamTaskId)).toMatchObject({ health: 'blocked', state: 'submitted' });
      f.dependencies.advance(owner, { ...step, kind: 'reopen', expectedRevision: 3, mutationId: id() });
      expect(f.dependencies.read(owner, scope, edge.dependencyId)).toMatchObject({ state: 'requested', blocking: true });
      expect(f.dependencies.advance(owner, verify)).toMatchObject({ status: 'replayed', dependency: { state: 'verified' } });
      expect(f.db.query('SELECT count(*) AS n FROM tc_dependency_events').get()).toEqual({ n: 5 });
    } finally { f.close(); }
  });

  test('restores verified projection and receipt after process connections close, allowing an explicit task transition', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wa-tc-handoff-restart-'));
    const path = join(dir, 'test.sqlite3');
    const f = fixture(path);
    const edge = request();
    let receiptId: string;
    try {
      try {
        f.dependencies.request(owner, edge);
        const step = { ...scope, dependencyId: edge.dependencyId, occurredAt: baseTime + 21 };
        f.dependencies.advance(f.upstream, { ...step, kind: 'offer', completeness: 'complete',
          evidenceId: f.complete.id, expectedRevision: 0, mutationId: id() });
        const receipt = f.acknowledge(f.complete);
        receiptId = receipt.id;
        f.dependencies.advance(f.downstream, { ...step, kind: 'receive', artifactEvidenceId: f.complete.id,
          evidenceId: receipt.id, expectedRevision: 1, mutationId: id() });
        f.dependencies.advance(owner, { ...step, kind: 'verify', artifactEvidenceId: f.complete.id,
          receiptEvidenceId: receipt.id, expectedRevision: 2, mutationId: id() });
        expect(f.completeDownstream()).toMatchObject({ status: 'committed', revision: 4 });
      } finally { f.close(); }

      using db = open(path);
      const newDirectory = new ContactIdentityDirectory();
      try {
        const restored = connect(db, newDirectory).dependencies;
        expect(restored.read(owner, scope, edge.dependencyId)).toMatchObject({ state: 'verified', blocking: false,
          receiptEvidenceId: receiptId, artifactEvidenceId: f.complete.id, revision: 3 });
        expect(db.query('SELECT count(*) AS n FROM tc_dependency_events').get()).toEqual({ n: 4 });
      } finally { newDirectory.close(); }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
