import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Criterion, EvidenceRef, Task } from '../../src/agent/team-coordinator/contracts.js';
import { TeamCoordinatorRepository } from '../../src/agent/team-coordinator/repository.js';
import type { TaskCommand } from '../../src/agent/team-coordinator/reducer';

const ids = Array.from({ length: 16 }, () => crypto.randomUUID());

function id(index: number): string {
  const value = ids[index];
  if (value === undefined) throw new Error('Invalid fixture index');
  return value;
}

const scope = { workspaceId: id(0), projectId: id(1), objectiveId: id(2) };
const baselineCriterion: Criterion = {
  ...scope, taskId: id(3), id: crypto.randomUUID(), reviewerId: id(6), verification: 'reviewer_evidence',
};
const task: Task = {
  ...scope, id: id(3), assigneeId: id(4), title: 'Prepare report', dueAt: null,
  zone: 'Africa/Cairo', state: 'proposed', health: 'unknown', revision: 0, criteriaIds: [baselineCriterion.id],
};

const initial = {
  kind: 'create' as const,
  task,
  criteria: [baselineCriterion],
  mutationId: id(5),
  actorId: id(6),
  occurredAt: 1000,
  outboxId: id(7),
};

function open(path = ':memory:'): Database {
  const db = new Database(path);
  db.exec('PRAGMA foreign_keys = ON');
  return db;
}

function seed(repo: TeamCoordinatorRepository): void {
  repo.createProject(scope.workspaceId, scope.projectId);
  repo.createObjective(scope);
}

function count(db: Database, sql: string): number | undefined {
  return db.query<{ count: number }, []>(sql).get()?.count;
}

describe('coordinator SQLite persistence', () => {
  test('requires foreign keys without altering an unconfigured legacy connection', () => {
    const db = new Database(':memory:');
    try {
      db.exec('PRAGMA foreign_keys = OFF');
      expect(() => new TeamCoordinatorRepository(db)).toThrow('foreign keys');
      expect(db.query('PRAGMA foreign_keys').get()).toEqual({ foreign_keys: 0 });
    } finally {
      db.close();
    }
  });

  test('reopens a migrated database and returns exact mutation replay without writing rows', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wa-tc-db-'));
    const path = join(dir, 'test.sqlite3');
    try {
      {
        using writer = open(path);
        writer.exec("CREATE TABLE unrelated(value TEXT); INSERT INTO unrelated VALUES ('preserved')");
        const repo = new TeamCoordinatorRepository(writer);
        seed(repo);
        expect(repo.commitTask(initial)).toEqual({ status: 'committed', revision: 0 });
      }

      using reader = open(path);
      const reopened = new TeamCoordinatorRepository(reader);
      expect(reopened.getTask(scope, task.id)).toEqual(task);
      expect(reopened.commitTask(initial)).toEqual({ status: 'replayed', revision: 0 });
      expect(count(reader, 'SELECT count(*) AS count FROM tc_tasks')).toBe(1);
      expect(count(reader, 'SELECT count(*) AS count FROM tc_events')).toBe(1);
      expect(count(reader, 'SELECT count(*) AS count FROM tc_outbox')).toBe(1);
      expect(reader.query('SELECT value FROM unrelated').get()).toEqual({ value: 'preserved' });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('labels results within an outer transaction as staged and allows exact durable retry after rollback', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wa-tc-staged-'));
    const path = join(dir, 'test.sqlite3');
    try {
      using writer = open(path);
      using reader = open(path);
      const repo = new TeamCoordinatorRepository(writer);
      const observer = new TeamCoordinatorRepository(reader);
      seed(repo);
      expect(() => writer.transaction(() => {
        expect(repo.commitTask(initial)).toEqual({ status: 'staged', revision: 0 });
        expect(repo.commitTask(initial)).toEqual({ status: 'staged_replay', revision: 0 });
        expect(repo.getTask(scope, task.id)).toEqual(task);
        expect(observer.getTask(scope, task.id)).toBeNull();
        expect(count(reader, 'SELECT count(*) AS count FROM tc_events')).toBe(0);
        expect(count(reader, 'SELECT count(*) AS count FROM tc_outbox')).toBe(0);
        throw new Error('synthetic outer rollback');
      }).immediate()).toThrow('synthetic outer rollback');
      expect(repo.getTask(scope, task.id)).toBeNull();
      expect(repo.commitTask(initial)).toEqual({ status: 'committed', revision: 0 });
      expect(observer.commitTask(initial)).toEqual({ status: 'replayed', revision: 0 });
      expect(observer.getTask(scope, task.id)).toEqual(task);
      expect(count(reader, 'SELECT count(*) AS count FROM tc_events')).toBe(1);
      expect(count(reader, 'SELECT count(*) AS count FROM tc_outbox')).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('reports a retriable write conflict without changing either connection policy or duplicating a transition', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wa-tc-busy-'));
    const path = join(dir, 'test.sqlite3');
    try {
      using writer = open(path);
      using contender = open(path);
      contender.exec('PRAGMA busy_timeout = 5');
      const repo = new TeamCoordinatorRepository(writer);
      const competing = new TeamCoordinatorRepository(contender);
      seed(repo);
      repo.commitTask(initial);
      const transition = (command: TaskCommand) => ({
        ...scope, kind: 'transition' as const, taskId: task.id, command,
        mutationId: crypto.randomUUID(), actorId: initial.actorId, occurredAt: 1001,
        outboxId: crypto.randomUUID(),
      });
      const start = transition({ kind: 'start', expectedRevision: 1 });
      writer.transaction(() => {
        repo.commitTask(transition({ kind: 'assign', expectedRevision: 0 }));
        let blocked: unknown;
        try { competing.commitTask(start); }
        catch (error) { blocked = error; }
        expect(blocked).toMatchObject({ name: 'TeamCoordinatorBusyError' });
        expect(competing.getTask(scope, task.id)).toMatchObject({ state: 'proposed', revision: 0 });
        expect(count(contender, 'SELECT count(*) AS count FROM tc_events')).toBe(1);
        expect(count(contender, 'SELECT count(*) AS count FROM tc_outbox')).toBe(1);
      }).immediate();
      expect(competing.commitTask(start)).toEqual({ status: 'committed', revision: 2 });
      expect(competing.commitTask(start)).toEqual({ status: 'replayed', revision: 2 });
      expect(competing.getTask(scope, task.id)).toMatchObject({ state: 'in_progress', revision: 2 });
      expect(count(contender, 'SELECT count(*) AS count FROM tc_events')).toBe(3);
      expect(count(contender, 'SELECT count(*) AS count FROM tc_outbox')).toBe(3);
      expect(writer.query('PRAGMA busy_timeout').get()).toEqual({ timeout: 0 });
      expect(contender.query('PRAGMA busy_timeout').get()).toEqual({ timeout: 5 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('rejects changed intent for the same mutation and prevents scoped reads across projects', () => {
    using db = open();
    const repo = new TeamCoordinatorRepository(db);
    seed(repo);
    repo.commitTask(initial);

    expect(() => repo.commitTask({ ...initial, task: { ...task, title: 'Changed title' } }))
      .toThrow('mutation conflict');
    expect(repo.getTask({ ...scope, projectId: id(8) }, task.id)).toBeNull();
    expect(count(db, 'SELECT count(*) AS count FROM tc_events')).toBe(1);
  });

  test('requires objective and project to match workspace before accepting a task', () => {
    using db = open();
    const repo = new TeamCoordinatorRepository(db);
    seed(repo);
    repo.createProject(scope.workspaceId, id(8));
    for (const outside of [{ projectId: id(8) }, { workspaceId: id(9) }]) {
      expect(() => repo.commitTask({ ...initial, task: { ...task, ...outside },
        criteria: [{ ...baselineCriterion, ...outside }] })).toThrow('FOREIGN KEY constraint failed');
    }
    expect(count(db, 'SELECT count(*) AS count FROM tc_tasks')).toBe(0);
    expect(count(db, 'SELECT count(*) AS count FROM tc_events')).toBe(0);
    expect(count(db, 'SELECT count(*) AS count FROM tc_outbox')).toBe(0);
  });

  test('applies one optimistic revision and rolls back a later write failure', () => {
    using db = open();
    const repo = new TeamCoordinatorRepository(db);
    seed(repo);
    repo.commitTask(initial);
    const update = {
      ...scope, kind: 'transition' as const, taskId: task.id, mutationId: id(10),
      actorId: initial.actorId, occurredAt: initial.occurredAt, outboxId: initial.outboxId,
      command: { kind: 'assign' as const, expectedRevision: 0 },
    };
    expect(() => repo.commitTask(update)).toThrow('UNIQUE constraint failed: tc_outbox');
    expect(repo.getTask(scope, task.id)).toEqual(task);
    expect(count(db, 'SELECT count(*) AS count FROM tc_events')).toBe(1);
    expect(count(db, 'SELECT count(*) AS count FROM tc_outbox')).toBe(1);

    const corrected = { ...update, outboxId: id(11) };
    expect(repo.commitTask(corrected)).toEqual({ status: 'committed', revision: 1 });
    expect(repo.commitTask(initial)).toEqual({ status: 'replayed', revision: 0 });
    expect(repo.getTask(scope, task.id)).toEqual({ ...task, state: 'assigned', revision: 1 });
    expect(() => repo.commitTask({ ...corrected, mutationId: id(12), outboxId: id(13) }))
      .toThrow('stale_revision');
    expect(count(db, 'SELECT count(*) AS count FROM tc_events')).toBe(2);
    expect(count(db, 'SELECT count(*) AS count FROM tc_outbox')).toBe(2);
  });

  test('rejects creation without one complete, viable reviewer policy', () => {
    using db = open();
    const repo = new TeamCoordinatorRepository(db);
    seed(repo);
    expect(() => repo.commitTask({ ...initial, task: { ...task, criteriaIds: [] }, criteria: [] }))
      .toThrow('requires at least one criterion');
    const differentReviewer = { ...baselineCriterion, id: crypto.randomUUID(), reviewerId: crypto.randomUUID() };
    expect(() => repo.commitTask({
      ...initial, task: { ...task, criteriaIds: [baselineCriterion.id, differentReviewer.id] },
      criteria: [baselineCriterion, differentReviewer],
    })).toThrow('requires one reviewer');
    expect(count(db, 'SELECT count(*) AS count FROM tc_tasks')).toBe(0);
    expect(count(db, 'SELECT count(*) AS count FROM tc_events')).toBe(0);
    expect(count(db, 'SELECT count(*) AS count FROM tc_outbox')).toBe(0);
  });

  test('rejects unknown command fields before recording an otherwise-valid transition', () => {
    using db = open();
    const repo = new TeamCoordinatorRepository(db);
    seed(repo);
    repo.commitTask(initial);
    const command = { kind: 'assign' as const, expectedRevision: 0, extraneous: 'ordinary extra field' };
    expect(() => repo.commitTask({ ...scope, kind: 'transition', taskId: task.id,
      mutationId: id(10), actorId: initial.actorId, outboxId: id(11), occurredAt: 1001, command }))
      .toThrow('Unknown command field');
    expect(repo.getTask(scope, task.id)).toMatchObject({ revision: 0, state: 'proposed' });
    expect(count(db, 'SELECT count(*) AS count FROM tc_events')).toBe(1);
    expect(count(db, 'SELECT count(*) AS count FROM tc_outbox')).toBe(1);
  });

  test('cannot complete a proposed task by supplying a different projection', () => {
    using db = open();
    const repo = new TeamCoordinatorRepository(db);
    seed(repo);
    expect(() => repo.commitTask({ ...initial, task: { ...task, state: 'completed' } })).toThrow();
    expect(repo.getTask(scope, task.id)).toBeNull();
  });

  test('retains attributed review and submission evidence when a completed task reopens', () => {
    using db = open();
    const repo = new TeamCoordinatorRepository(db);
    seed(repo);
    const criterion: Criterion = {
      ...scope, taskId: task.id, id: crypto.randomUUID(),
      reviewerId: initial.actorId, verification: 'reviewer_evidence',
    };
    const claim: EvidenceRef = {
      workspaceId: scope.workspaceId, projectId: scope.projectId, taskId: task.id,
      authorId: task.assigneeId, id: crypto.randomUUID(), kind: 'participant_claim',
      sourceId: 'synthetic-claim-source', observedAt: 1, recordedAt: 2, excerptHash: 'a'.repeat(64),
    };
    const evidence: EvidenceRef = {
      ...claim, id: crypto.randomUUID(), kind: 'artifact', sourceId: 'synthetic-artifact-source',
    };
    repo.commitTask({ ...initial, task: { ...task, criteriaIds: [criterion.id] }, criteria: [criterion] });
    const commit = (command: TaskCommand, actorId = initial.actorId) => repo.commitTask({
      ...scope, kind: 'transition', taskId: task.id, occurredAt: 1000, actorId,
      mutationId: crypto.randomUUID(), outboxId: crypto.randomUUID(), command,
    });
    commit({ kind: 'assign', expectedRevision: 0 });
    commit({ kind: 'start', expectedRevision: 1 });
    expect(() => commit({ kind: 'submit', expectedRevision: 2, claim }))
      .toThrow('submission actor does not match assignee');
    expect(repo.getTask(scope, task.id)).toMatchObject({ state: 'in_progress', revision: 2 });
    expect(count(db, 'SELECT count(*) AS count FROM tc_events')).toBe(3);
    expect(count(db, 'SELECT count(*) AS count FROM tc_outbox')).toBe(3);
    commit({ kind: 'submit', expectedRevision: 2, claim }, claim.authorId);
    expect(() => commit({
      kind: 'complete', expectedRevision: 3, reviewerId: criterion.reviewerId,
      checks: [{ criterion, evidence }],
    }, claim.authorId)).toThrow('review actor does not match reviewer');
    expect(repo.getTask(scope, task.id)).toMatchObject({ state: 'submitted', revision: 3 });
    expect(count(db, 'SELECT count(*) AS count FROM tc_events')).toBe(4);
    expect(count(db, 'SELECT count(*) AS count FROM tc_outbox')).toBe(4);
    commit({
      kind: 'complete', expectedRevision: 3, reviewerId: criterion.reviewerId,
      checks: [{ criterion, evidence }],
    });
    expect(() => commit({
      kind: 'reopen', expectedRevision: 4, reviewerId: criterion.reviewerId, criterion,
    }, claim.authorId)).toThrow('review actor does not match reviewer');
    expect(repo.getTask(scope, task.id)).toMatchObject({ state: 'completed', revision: 4 });
    expect(count(db, 'SELECT count(*) AS count FROM tc_events')).toBe(5);
    expect(count(db, 'SELECT count(*) AS count FROM tc_outbox')).toBe(5);
    commit({ kind: 'reopen', expectedRevision: 4, reviewerId: criterion.reviewerId, criterion });
    expect(repo.getTask(scope, task.id)).toMatchObject({ state: 'in_progress', revision: 5 });
    expect(repo.getEvidence(scope, task.id, claim.id)).toEqual(claim);
    expect(repo.getEvidence(scope, task.id, evidence.id)).toEqual(evidence);
    const history = db.query<{ event_json: string; kind: string }, []>(
      'SELECT event_json, kind FROM tc_events WHERE revision >= 3 ORDER BY revision',
    ).all();
    expect(history.map(row => row.kind)).toEqual(['task.submitted', 'task.completed', 'task.reopened']);
    expect(history.map(row => JSON.parse(row.event_json))).toEqual([
      { kind: 'task.submitted', claimEvidenceId: claim.id },
      { kind: 'task.completed', reviewerId: criterion.reviewerId, checks: [
        { criterionId: criterion.id, evidenceId: evidence.id, verification: 'reviewed_evidence' },
      ] },
      { kind: 'task.reopened', reviewerId: criterion.reviewerId, criterionId: criterion.id },
    ]);
  });

  test('recovers trusted criterion policy and source-attributed evidence from disk without cross-scope reads', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wa-tc-proof-'));
    const path = join(dir, 'test.sqlite3');
    const criterion: Criterion = {
      ...scope, taskId: task.id, id: id(14), reviewerId: initial.actorId, verification: 'self_attestation',
    };
    const claim: EvidenceRef = {
      workspaceId: scope.workspaceId, projectId: scope.projectId, taskId: task.id,
      authorId: task.assigneeId, id: id(15), kind: 'participant_claim',
      sourceId: 'opaque-source-reference', observedAt: 1, recordedAt: 2, excerptHash: 'b'.repeat(64),
    };
    try {
      {
        using writer = open(path);
        const repo = new TeamCoordinatorRepository(writer);
        seed(repo);
        repo.commitTask({ ...initial, task: { ...task, criteriaIds: [criterion.id] }, criteria: [criterion] });
        const transition = {
          ...scope, kind: 'transition' as const, taskId: task.id,
          actorId: initial.actorId, occurredAt: initial.occurredAt,
        };
        const commit = (command: TaskCommand, actorId = initial.actorId) => repo.commitTask({
          ...transition, actorId, command, mutationId: crypto.randomUUID(), outboxId: crypto.randomUUID(),
        });
        commit({ kind: 'assign', expectedRevision: 0 });
        commit({ kind: 'start', expectedRevision: 1 });
        commit({ kind: 'submit', expectedRevision: 2, claim }, claim.authorId);

        expect(() => commit({ kind: 'complete', expectedRevision: 3, reviewerId: criterion.reviewerId,
          checks: [{ criterion, evidence: { ...claim, sourceId: 'conflicting-source' } }] }))
          .toThrow('evidence reference conflict');
        expect(() => commit({ kind: 'complete', expectedRevision: 3, reviewerId: criterion.reviewerId,
          checks: [{ criterion: { ...criterion, verification: 'reviewer_evidence' },
            evidence: { ...claim, id: crypto.randomUUID(), kind: 'artifact' } }] }))
          .toThrow('criterion policy conflict');
        expect(repo.getTask(scope, task.id)).toMatchObject({ state: 'submitted', revision: 3 });
        expect(count(writer, 'SELECT count(*) AS count FROM tc_events')).toBe(4);
        expect(count(writer, 'SELECT count(*) AS count FROM tc_outbox')).toBe(4);

        commit({ kind: 'complete', expectedRevision: 3, reviewerId: criterion.reviewerId,
          checks: [{ criterion, evidence: claim }] });
      }

      using reader = open(path);
      const reopened = new TeamCoordinatorRepository(reader);
      expect(reopened.getCriterion(scope, task.id, criterion.id)).toEqual(criterion);
      expect(reopened.getEvidence(scope, task.id, claim.id)).toEqual(claim);
      expect(reopened.getCriterion({ ...scope, projectId: id(8) }, task.id, criterion.id)).toBeNull();
      expect(reopened.getEvidence({ ...scope, objectiveId: id(9) }, task.id, claim.id)).toBeNull();
      expect(count(reader, 'SELECT count(*) AS count FROM tc_evidence')).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('persists reviewer artifacts and supersedes chain irrespective of check order, and replays canonically', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wa-tc-evidence-chain-'));
    const path = join(dir, 'test.sqlite3');
    const pair = [baselineCriterion, { ...baselineCriterion, id: crypto.randomUUID() }]
      .toSorted((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    const [correctionCriterion, originalCriterion] = pair;
    if (!correctionCriterion || !originalCriterion) throw new Error('Incomplete criterion fixture');
    const claim: EvidenceRef = {
      workspaceId: scope.workspaceId, projectId: scope.projectId, taskId: task.id,
      authorId: task.assigneeId, id: crypto.randomUUID(), kind: 'participant_claim',
      sourceId: 'submitted-reference', observedAt: 1, recordedAt: 2, excerptHash: 'b'.repeat(64),
    };
    const original: EvidenceRef = {
      ...claim, id: crypto.randomUUID(), kind: 'artifact', authorId: initial.actorId,
      sourceId: 'reviewer-original', observedAt: 3, recordedAt: 4, excerptHash: 'c'.repeat(64),
    };
    const correction: EvidenceRef = {
      ...original, id: crypto.randomUUID(), sourceId: 'reviewer-correction',
      observedAt: 5, recordedAt: 6, excerptHash: 'd'.repeat(64), supersedesId: original.id,
    };
    const meta = { ...scope, kind: 'transition' as const, taskId: task.id, occurredAt: 1001,
      actorId: initial.actorId, mutationId: crypto.randomUUID(), outboxId: crypto.randomUUID() };
    const checks = [{ criterion: correctionCriterion, evidence: correction }, { criterion: originalCriterion, evidence: original }];
    const completion = { ...meta, command: { kind: 'complete' as const, expectedRevision: 3,
      reviewerId: initial.actorId, checks } };
    try {
      {
        using writer = open(path);
        const repo = new TeamCoordinatorRepository(writer);
        seed(repo);
        repo.commitTask({ ...initial, task: { ...task, criteriaIds: pair.map(criterion => criterion.id) },
          criteria: pair });
        const commit = (command: TaskCommand, actorId = initial.actorId) => repo.commitTask({
          ...meta, actorId, mutationId: crypto.randomUUID(), outboxId: crypto.randomUUID(), command,
        });
        commit({ kind: 'assign', expectedRevision: 0 });
        commit({ kind: 'start', expectedRevision: 1 });
        commit({ kind: 'submit', expectedRevision: 2, claim }, claim.authorId);
        expect(() => repo.commitTask({ ...completion, command: { ...completion.command, checks: [
          { criterion: correctionCriterion, evidence: { ...correction, supersedesId: crypto.randomUUID() } },
          { criterion: originalCriterion, evidence: original },
        ] } })).toThrow('Missing or cyclic evidence predecessor');
        expect(repo.getEvidence(scope, task.id, original.id)).toBeNull();
        expect(repo.getEvidence(scope, task.id, correction.id)).toBeNull();
        expect(repo.getTask(scope, task.id)).toMatchObject({ state: 'submitted', revision: 3 });
        expect(count(writer, 'SELECT count(*) AS count FROM tc_events')).toBe(4);
        expect(count(writer, 'SELECT count(*) AS count FROM tc_outbox')).toBe(4);
        expect(() => repo.commitTask({ ...completion, outboxId: initial.outboxId }))
          .toThrow('UNIQUE constraint failed: tc_outbox');
        expect(repo.getEvidence(scope, task.id, claim.id)).toEqual(claim);
        expect(repo.getEvidence(scope, task.id, original.id)).toBeNull();
        expect(repo.getEvidence(scope, task.id, correction.id)).toBeNull();
        expect(repo.getTask(scope, task.id)).toMatchObject({ state: 'submitted', revision: 3 });
        expect(count(writer, 'SELECT count(*) AS count FROM tc_events')).toBe(4);
        expect(count(writer, 'SELECT count(*) AS count FROM tc_outbox')).toBe(4);
        expect(repo.commitTask(completion)).toEqual({ status: 'committed', revision: 4 });
      }

      using reader = open(path);
      const restored = new TeamCoordinatorRepository(reader);
      expect(restored.getEvidence(scope, task.id, original.id)).toEqual(original);
      expect(restored.getEvidence(scope, task.id, correction.id)).toEqual(correction);
      expect(restored.commitTask({ ...completion, command: { ...completion.command, checks: checks.toReversed() } }))
        .toEqual({ status: 'replayed', revision: 4 });
      expect(count(reader, 'SELECT count(*) AS count FROM tc_evidence')).toBe(3);
      expect(count(reader, 'SELECT count(*) AS count FROM tc_events')).toBe(5);
      expect(count(reader, 'SELECT count(*) AS count FROM tc_outbox')).toBe(5);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
