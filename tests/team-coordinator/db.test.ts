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
const task: Task = {
  ...scope, id: id(3), assigneeId: id(4), title: 'Prepare report', dueAt: null,
  zone: 'Africa/Cairo', state: 'proposed', health: 'unknown', revision: 0, criteriaIds: [],
};

const initial = {
  kind: 'create' as const,
  task,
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
    expect(() => repo.commitTask({ ...initial, task: { ...task, projectId: id(8) } })).toThrow();
    expect(() => repo.commitTask({ ...initial, task: { ...task, workspaceId: id(9) } })).toThrow();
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
});
