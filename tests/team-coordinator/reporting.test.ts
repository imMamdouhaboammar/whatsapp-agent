import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { TeamApprovalStore } from '../../src/agent/team-coordinator/approval-store';
import type { TeamTextInput } from '../../src/agent/team-coordinator/delivery';
import type { TeamPolicyRuntime } from '../../src/agent/team-coordinator/policy';
import { TeamPolicyStore } from '../../src/agent/team-coordinator/policy-store';
import { ContactIdentityDirectory } from '../../src/identity/contact-directory';
import { migrateApprovalSchema } from '../../src/agent/team-coordinator/approval-schema';
import { migrateDependencySchema } from '../../src/agent/team-coordinator/dependency-schema';
import { ExecutiveDigestProjection } from '../../src/agent/team-coordinator/reporting';
import { TeamCoordinatorRepository } from '../../src/agent/team-coordinator/repository';
import type { Criterion, EvidenceRef, TaskScope } from '../../src/agent/team-coordinator/contracts';
import type { TaskCommand } from '../../src/agent/team-coordinator/reducer';

const id = () => crypto.randomUUID();
const now = 1800000000000;
const elapsed = 500;
const ownerId = id();
const memberId = id();
const workspaceId = id();
const scope: TaskScope = { workspaceId, projectId: id(), objectiveId: id() };
const otherProject: TaskScope = { workspaceId, projectId: id(), objectiveId: id() };
const otherWorkspace: TaskScope = { workspaceId: id(), projectId: id(), objectiveId: id() };
const owner = { workspaceId, projectId: scope.projectId, actorId: ownerId, role: 'owner' as const };

function fixture() {
  const db = new Database(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  const tasks = new TeamCoordinatorRepository(db);
  for (const item of [scope, otherProject, otherWorkspace]) {
    tasks.createProject(item.workspaceId, item.projectId);
    tasks.createObjective(item);
  }
  function makeTask(taskScope: TaskScope, stage: 'verified' | 'attested' | 'submitted' | 'open', dueAt = now - 1000) {
    const taskId = id();
    const criterion: Criterion = { ...taskScope, taskId, id: id(), reviewerId: ownerId,
      verification: stage === 'attested' ? 'self_attestation' : 'reviewer_evidence' };
    const metadata = (actorId = ownerId) => ({ ...taskScope, actorId, occurredAt: now - 100, mutationId: id(), outboxId: id() });
    const transition = (command: TaskCommand, actorId = ownerId) =>
      tasks.commitTask({ ...metadata(actorId), kind: 'transition', taskId, command });
    tasks.commitTask({ ...metadata(), kind: 'create', criteria: [criterion],
      task: { ...taskScope, id: taskId, assigneeId: memberId, title: 'Fixture name; not public output',
        dueAt, zone: 'UTC', state: 'proposed', health: 'unknown', revision: 0, criteriaIds: [criterion.id] } });
    transition({ kind: 'assign', expectedRevision: 0 });
    transition({ kind: 'start', expectedRevision: 1 });
    const claim: EvidenceRef = { workspaceId: taskScope.workspaceId, projectId: taskScope.projectId, taskId,
      id: id(), kind: 'participant_claim', authorId: memberId,
      sourceId: 'private-chat-identifier', observedAt: now - elapsed, recordedAt: now - 250, excerptHash: 'a'.repeat(64) };
    const proof: EvidenceRef = { ...claim, id: id(), kind: 'artifact', sourceId: 'https://private.invalid/sensitive.pdf' };
    if (stage !== 'open') transition({ kind: 'submit', expectedRevision: 2, claim }, memberId);
    if (stage === 'verified' || stage === 'attested') {
      transition({ kind: 'complete', expectedRevision: 3, reviewerId: ownerId,
        checks: [{ criterion, evidence: stage === 'attested' ? claim : proof }] });
    }
    return { taskId, claim, proof, criterion };
  }
  return { db, tasks, makeTask, report: new ExecutiveDigestProjection(db, () => owner), Report: ExecutiveDigestProjection };
}

test('reads page-scoped task verification, reports unknown proof, and never returns private sources', () => {
  const f = fixture();
  try {
    const reviewed = f.makeTask(scope, 'verified');
    const attested = f.makeTask(scope, 'attested');
    const submitted = f.makeTask(scope, 'submitted');
    const missing = f.makeTask(scope, 'verified');
    const foreign = f.makeTask(otherProject, 'verified');
    const foreignWorkspace = f.makeTask(otherWorkspace, 'verified');
    f.db.query('DELETE FROM tc_evidence WHERE workspace_id = ? AND evidence_id = ?').run(workspaceId, missing.proof.id);
    const before = f.db.query('SELECT count(*) AS n FROM tc_events').get();
    f.db.exec('PRAGMA query_only = ON');
    const report = f.report.read({ workspaceId, projectId: scope.projectId, limit: 10 }, now);
    expect(report.cutoffAt).toBe(now);
    expect(report.counts).toMatchObject({ basis: 'page', reviewedComplete: 1, selfAttestedComplete: 1, participantClaims: 1, unknown: 1 });
    expect(report.tasks).toContainEqual(expect.objectContaining({
      taskId: reviewed.taskId, substantiation: 'reviewed_complete',
      source: { taskEventAt: now - 100, observedAt: now - elapsed, ageMs: elapsed },
      evidence: [{ evidenceId: reviewed.proof.id, kind: 'artifact', observedAt: now - elapsed }],
    }));
    expect(report.tasks).toContainEqual(expect.objectContaining({ taskId: attested.taskId, substantiation: 'self_attested_complete' }));
    expect(report.tasks).toContainEqual(expect.objectContaining({ taskId: submitted.taskId, substantiation: 'participant_claim' }));
    expect(report.tasks).toContainEqual(expect.objectContaining({ taskId: missing.taskId, substantiation: 'unknown' }));
    expect(report.tasks.map((task: { taskId: string }) => task.taskId)).not.toContain(foreign.taskId);
    expect(report.tasks.map((task: { taskId: string }) => task.taskId)).not.toContain(foreignWorkspace.taskId);
    expect(JSON.stringify(report)).not.toContain('private');
    expect(report.sources).toMatchObject({ dependencies: 'unavailable', approvals: 'unavailable' });
    expect(f.db.query('SELECT count(*) AS n FROM tc_events').get()).toEqual(before);
  } finally { f.db.close(); }
});

test('refuses nonowner or different scope and uses keyset pages with page-only counters', () => {
  const f = fixture();
  try {
    for (let index = 0; index < 3; index++) f.makeTask(scope, 'open');
    f.makeTask(otherProject, 'open');
    f.makeTask(otherWorkspace, 'open');
    const request = { workspaceId, projectId: scope.projectId, limit: 2 };
    const nonOwner = new f.Report(f.db, () => ({ ...owner, role: 'participant' }));
    expect(() => nonOwner.read(request, now)).toThrow('Digest unavailable');
    expect(() => f.report.read({ ...request, projectId: otherProject.projectId }, now)).toThrow('Digest unavailable');
    expect(() => f.report.read({ ...request, workspaceId: otherWorkspace.workspaceId }, now)).toThrow('Digest unavailable');
    const first = f.report.read(request, now);
    expect(first.tasks).toHaveLength(2);
    expect(first.counts).toMatchObject({ basis: 'page', onPage: 2, overdueOpen: 2 });
    expect(first.nextCursor).not.toBeNull();
    const second = f.report.read({ ...request, after: first.nextCursor }, now);
    expect(second.tasks).toHaveLength(1);
    expect(second.nextCursor).toBeNull();
    expect(second.counts).toMatchObject({ basis: 'page', onPage: 1 });
  } finally { f.db.close(); }
});

test('projects only latest unexpired queue references and persisted dependency blockers', () => {
  const f = fixture();
  try {
    const downstream = f.makeTask(scope, 'open');
    const upstream = f.makeTask(scope, 'open');
    migrateDependencySchema(f.db);
    migrateApprovalSchema(f.db);
    const dependencyId = id();
    f.db.query(`INSERT INTO tc_dependencies
      (workspace_id,project_id,objective_id,dependency_id,upstream_task_id,downstream_task_id,state,revision,record_json)
      VALUES (?,?,?,?,?,?,'requested',0,'{}')`).run(workspaceId, scope.projectId, scope.objectiveId,
      dependencyId, upstream.taskId, downstream.taskId);
    const sourceId = id();
    const addProposal = (approvalId: string, source: string, revision: number, expiresAt: number) =>
      f.db.query(`INSERT INTO tc_approvals
      (workspace_id,project_id,objective_id,task_id,approval_id,source_id,source_revision,digest,purpose,instructions,proposed_at,expires_at)
      VALUES (?,?,?,?,?,?,?,?,'private details','[]',?,?)`).run(workspaceId, scope.projectId, scope.objectiveId,
        downstream.taskId, approvalId, source, revision, 'a'.repeat(64), now - 200, expiresAt);
    addProposal(id(), sourceId, 0, now + 3000);
    addProposal(id(), id(), 0, now - 1);
    const pending = id();
    addProposal(pending, sourceId, 1, now + 3000);
    const digest = f.report.read({ workspaceId, projectId: scope.projectId }, now);
    expect(digest.sources).toMatchObject({ dependencies: 'available', approvals: 'available' });
    expect(digest.tasks).toContainEqual(expect.objectContaining({
      taskId: downstream.taskId, blocker: 'dependency_pending',
      dependencies: { items: [{ dependencyId, state: 'requested' }], hasMore: false },
      decisions: { items: [{ approvalId: pending, proposedAt: now - 200, expiresAt: now + 3000, eligibility: 'unknown' }], hasMore: false },
    }));
    expect(JSON.stringify(digest)).not.toContain('private');
  } finally { f.db.close(); }
});

test('an exact approval made stale by a real task transition remains an unvalidated queue reference', () => {
  const f = fixture();
  const directory = new ContactIdentityDirectory({ now: () => now, verifyEvidence: () => true });
  try {
    const task = f.makeTask(scope, 'open', now + 90000);
    const jid = '15550100123@s.whatsapp.net';
    const alias = '90123@lid';
    const consentSource = id();
    const authority = { workspaceId, ownerId, coordinatorId: id(), brandId: 'synthetic-reporting', transportAccountId: id() };
    const coordinator = { workspaceId, actorId: authority.coordinatorId, role: 'coordinator' as const };
    for (const address of [jid, alias]) directory.observeAlias({ brandId: authority.brandId, jid: address });
    directory.verifyAliasRelationship({ brandId: authority.brandId, primaryJid: jid, relatedJid: alias,
      source: 'owner_verified', evidenceRef: consentSource });
    const policy = new TeamPolicyStore(f.db, authority, directory);
    policy.recordEnrollment(owner, { ...scope, memberId, jid, intent: 'grant', consentSource, expectedRevision: 0 }, now);
    const grantId = id();
    const purpose = 'private-proposed-reminder';
    policy.issueGrant(owner, { ...scope, grantId, expectedRevision: 0, memberIds: [memberId], actions: ['ask'],
      purpose, mode: 'copilot', maxActions: 2, startsAt: now, endsAt: now + 120000, policyRevision: 2,
      approvedInstructionIds: [] });
    const input: TeamTextInput = {
      sourceKind: 'team', sourceId: id(), sourceRevision: 1, policyRevision: 2, actionKind: 'text',
      chatId: jid, text: 'private exact proposal text', expiresAt: now + 60000,
      recipientBinding: directory.bindRecipient({ brandId: authority.brandId, jid }),
      team: { ...scope, taskId: task.taskId, taskRevision: 2, memberId, enrollmentRevision: 1, consentGeneration: 1,
        grantId, grantRevision: 1, approvalId: id(), approvalRevision: 1, transportAccountId: authority.transportAccountId, action: 'ask' },
    };
    const runtime: TeamPolicyRuntime = { now, policyRevision: 2, projectMode: 'copilot', chatMode: 'autopilot',
      usedActions: 0, paused: false, risk: 'standard', delivery: { transport: 'meta-cloud',
        transportAccountId: authority.transportAccountId, releaseApproved: true, recipientOptIn: true,
        humanEscalation: true, initiating: false, lastInboundAt: now - 100, approvedTemplate: false } };
    const approvals = new TeamApprovalStore(f.db, authority, directory);
    expect(approvals.propose(coordinator, input, { purpose }, runtime)).toMatchObject({ state: 'pending' });
    f.tasks.commitTask({ ...scope, taskId: task.taskId, kind: 'transition', actorId: memberId,
      command: { kind: 'submit', expectedRevision: 2, claim: task.claim }, occurredAt: now + 1, mutationId: id(), outboxId: id() });
    expect(() => approvals.decide(owner, input, { mutationId: id(), expectedRevision: 0, decision: 'approve' },
      { ...runtime, now: now + 2 })).toThrow('unavailable');
    f.db.exec('PRAGMA query_only = ON');
    const report = f.report.read({ workspaceId, projectId: scope.projectId }, now + 2);
    expect(report.tasks[0]?.decisions?.items).toEqual([{
      approvalId: input.team.approvalId, proposedAt: now, expiresAt: input.expiresAt, eligibility: 'unknown',
    }]);
    expect(JSON.stringify(report)).not.toContain('private');
  } finally { directory.close(); f.db.close(); }
});
