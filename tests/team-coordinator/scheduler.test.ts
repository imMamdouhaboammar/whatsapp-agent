import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CheckpointScheduler, type CheckpointTick } from '../../src/agent/team-coordinator/scheduler';
import { TeamCoordinatorRepository } from '../../src/agent/team-coordinator/repository';

const id = () => crypto.randomUUID();
const spring = Date.parse('2026-03-08T06:59:00Z');
const minute = 60_000;
const calendar = {
  timeZone: 'America/New_York',
  working: [{ day: 0, fromMinute: 180, toMinute: 240 }],
  quiet: [{ day: 0, fromMinute: 195, toMinute: 210 }],
  leave: [{ from: spring + 31 * minute, to: spring + 33 * minute }],
};
const active = () => ({ decision: 'active' as const, calendar });
const anyDay = { timeZone: 'UTC', working: Array.from({ length: 7 }, (_, day) => ({ day, fromMinute: 0, toMinute: 1440 })),
  quiet: [], leave: [] };
const anytime = () => ({ decision: 'active' as const, calendar: anyDay });

function requireClaim(result: CheckpointTick | undefined) {
  if (result?.state !== 'claimed') throw new Error('Expected active checkpoint claim');
  return result;
}

function fixture(path = ':memory:') {
  const db = new Database(path);
  db.exec('PRAGMA foreign_keys = ON');
  const tasks = new TeamCoordinatorRepository(db);
  const workspaceId = id();
  const scope = { workspaceId, projectId: id(), objectiveId: id() };
  const reviewerId = id();
  const memberId = id();
  tasks.createProject(workspaceId, scope.projectId);
  tasks.createObjective(scope);
  function task() {
    const taskId = id();
    const criterionId = id();
    const meta = () => ({ mutationId: id(), occurredAt: spring - minute, actorId: reviewerId, outboxId: id() });
    tasks.commitTask({ kind: 'create', task: { ...scope, id: taskId, assigneeId: memberId, title: 'Synthetic checkpoint task',
      dueAt: null, zone: 'UTC', state: 'proposed', health: 'unknown', revision: 0, criteriaIds: [criterionId] },
    criteria: [{ ...scope, id: criterionId, taskId, reviewerId, verification: 'reviewer_evidence' }], ...meta() });
    tasks.commitTask({ ...scope, kind: 'transition', taskId, command: { kind: 'assign', expectedRevision: 0 }, ...meta() });
    return taskId;
  }
  const schedule = new CheckpointScheduler(db, workspaceId);
  const checkpoint = (taskId: string, dueAt = spring, expiresAt = spring + 120 * minute) => ({
    ...scope, checkpointId: id(), taskId, memberId, taskRevision: 1, dueAt, expiresAt,
  });
  return { db, scope, task, schedule, checkpoint, reopen: (newDb: Database) => new CheckpointScheduler(newDb, workspaceId) };
}

test('requires explicit calendar, respects spring DST, quiet windows and UTC leave', () => {
  const f = fixture();
  try {
    const first = f.checkpoint(f.task());
    f.schedule.schedule(first);
    expect(f.schedule.tick(spring, 'worker', 20, () => undefined)[0]).toMatchObject({ state: 'deferred', reason: 'policy_unavailable' });
    expect(f.schedule.tick(spring + minute, 'worker', 20, active)[0]).toMatchObject({ state: 'claimed', checkpointId: first.checkpointId });
    const quiet = f.checkpoint(f.task(), spring + 16 * minute);
    f.schedule.schedule(quiet);
    expect(f.schedule.tick(spring + 16 * minute, 'worker', 20, active)).toContainEqual({
      state: 'deferred', checkpointId: quiet.checkpointId, reason: 'quiet_hours',
    });
    const leave = f.checkpoint(f.task(), spring + 31 * minute);
    f.schedule.schedule(leave);
    expect(f.schedule.tick(spring + 31 * minute, 'worker', 20, active)).toContainEqual({
      state: 'deferred', checkpointId: leave.checkpointId, reason: 'leave',
    });
    expect(f.schedule.tick(spring + 33 * minute, 'worker', 20, active)).toContainEqual(expect.objectContaining({
      state: 'claimed', checkpointId: leave.checkpointId,
    }));
  } finally { f.db.close(); }
});

test('restarts with one live lease, rejects stale fences and persists revocation under claim', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tc-checkpoints-'));
  const path = join(dir, 'checkpoint.sqlite');
  const f = fixture(path);
  let restored: Database | undefined;
  try {
    const checkpoint = f.checkpoint(f.task());
    f.schedule.schedule(checkpoint);
    const first = f.schedule.tick(spring, 'worker-a', 1, anytime)[0];
    expect(first).toMatchObject({ state: 'claimed', fence: 1 });
    f.db.close();
    restored = new Database(path);
    restored.exec('PRAGMA foreign_keys = ON');
    const restarted = f.reopen(restored);
    expect(restarted.tick(spring + 1, 'worker-b', 1, anytime)).toEqual([]);
    const reclaim = restarted.tick(spring + minute, 'worker-b', 1, anytime)[0];
    expect(reclaim).toMatchObject({ state: 'claimed', fence: 2 });
    expect(restarted.finish(requireClaim(first), spring + minute, anytime)).toBe('stale');
    expect(restarted.finish(requireClaim(reclaim), spring + minute, () => ({ decision: 'revoked' }))).toBe('blocked');
    expect(restarted.status(checkpoint.checkpointId)).toMatchObject({ state: 'skipped', reason: 'revoked' });
  } finally {
    if (restored) restored.close(); else f.db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('collapses older due work, records pause and expiry, and stays within requested tick bound', () => {
  const f = fixture();
  try {
    const task = f.task();
    const old = f.checkpoint(task, spring - 10 * minute);
    const latest = f.checkpoint(task, spring - minute);
    const expired = f.checkpoint(f.task(), spring - 20 * minute, spring - 11 * minute);
    for (const item of [old, latest, expired]) f.schedule.schedule(item);
    expect(f.schedule.schedule(latest)).toBe('duplicate');
    expect(() => f.schedule.schedule({ ...latest, dueAt: spring })).toThrow('Checkpoint conflict');
    const first = f.schedule.tick(spring, 'worker', 2, () => ({ decision: 'paused' }));
    expect(first).toHaveLength(2);
    expect(first).toContainEqual({ state: 'skipped', checkpointId: expired.checkpointId, reason: 'expired' });
    expect(first).toContainEqual({ state: 'skipped', checkpointId: old.checkpointId, reason: 'superseded' });
    expect(f.schedule.tick(spring, 'worker', 2, () => ({ decision: 'paused' }))[0]).toMatchObject({
      state: 'deferred', checkpointId: latest.checkpointId, reason: 'paused',
    });
    expect(f.schedule.status(latest.checkpointId)).toMatchObject({ state: 'pending', reason: 'paused' });
    const ready = f.schedule.tick(spring + minute, 'worker', 2, anytime)[0];
    expect(ready).toMatchObject({ state: 'claimed', checkpointId: latest.checkpointId });
    expect(f.schedule.finish(requireClaim(ready), spring + minute, anytime)).toBe('handled');
  } finally { f.db.close(); }
});

test('declines another workspace claim and clock rollback before acquisition', () => {
  const a = fixture();
  const b = fixture();
  try {
    const first = a.checkpoint(a.task());
    a.schedule.schedule(first);
    b.schedule.schedule({ ...b.checkpoint(b.task()), checkpointId: first.checkpointId });
    const at = spring + 1000;
    const [aClaim] = a.schedule.tick(at, 'same-worker', 1, anytime);
    const [bClaim] = b.schedule.tick(at, 'same-worker', 1, anytime);
    expect(b.schedule.finish(requireClaim(aClaim), at, anytime)).toBe('stale');
    expect(a.schedule.finish(requireClaim(aClaim), spring, anytime)).toBe('stale');
    expect(b.schedule.finish(requireClaim(bClaim), at, anytime)).toBe('handled');
  } finally { a.db.close(); b.db.close(); }
});

test('rejects malformed owner calendar without crashing or claiming', () => {
  const f = fixture();
  try {
    const first = f.checkpoint(f.task());
    f.schedule.schedule(first);
    expect(f.schedule.tick(spring, 'worker', 1, () => ({
      decision: 'active', calendar: { ...anyDay, working: [null] },
    }))).toEqual([{ state: 'deferred', checkpointId: first.checkpointId, reason: 'calendar_unavailable' }]);
  } finally { f.db.close(); }
});
