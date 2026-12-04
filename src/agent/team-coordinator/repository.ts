import type { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { readSqliteText, sqliteTransaction } from '../../domain/sqlite-values';
import {
  isEpochMillis, isTeamCoordinatorId, parseCriterion, parseEvidenceRef, parseTask,
  type Criterion, type EvidenceRef, type Task, type TaskScope,
} from './contracts';
import {
  parseTaskCommand, reduceTaskTransition, type TaskCommand, type TaskTransition, type TaskTransitionEvent,
} from './reducer';
import { migrateCoordinatorSchema, requireCoordinatorForeignKeys } from './schema';

interface MutationMetadata {
  mutationId: string;
  actorId: string;
  occurredAt: number;
  outboxId: string;
}

type TaskMutation = MutationMetadata & (
  | { kind: 'create'; task: Task; criteria: readonly Criterion[] }
  | ({ kind: 'transition'; taskId: string; command: TaskCommand } & TaskScope)
);

interface TaskMutationResult {
  status: 'committed' | 'replayed' | 'staged' | 'staged_replay';
  revision: number;
}

function scopeKey(scope: TaskScope): [string, string, string] {
  requireIds(scope.workspaceId, scope.projectId, scope.objectiveId);
  return [scope.workspaceId, scope.projectId, scope.objectiveId];
}

function requireIds(...values: string[]): void {
  if (!values.every(isTeamCoordinatorId)) throw new TypeError('Invalid Team Coordinator identifier');
}

interface InitialTask {
  task: Task;
  criteria: Criterion[];
}

function digest(value: InitialTask | TaskCommand, metadata: MutationMetadata, key: readonly string[]): string {
  const serialized = JSON.stringify(
    [key, metadata.actorId, metadata.occurredAt, metadata.outboxId, value],
    (_field, item: unknown) => {
      if (item === null || typeof item !== 'object' || Array.isArray(item)) return item;
      return Object.fromEntries(Object.entries(item).toSorted(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
    },
  );
  return createHash('sha256').update(serialized).digest('hex');
}

function criterionList(task: Task, criteria: readonly Criterion[]): Criterion[] {
  if (task.criteriaIds.length === 0) throw new Error('Task requires at least one criterion');
  if (!Array.isArray(criteria) || criteria.length !== task.criteriaIds.length) {
    throw new Error('Task requires its complete criterion policy');
  }
  const byId = new Map<string, Criterion>();
  let reviewerId: string | undefined;
  for (const raw of criteria) {
    const criterion = parseCriterion(raw);
    if (criterion.workspaceId !== task.workspaceId || criterion.projectId !== task.projectId
      || criterion.objectiveId !== task.objectiveId || criterion.taskId !== task.id || byId.has(criterion.id)) {
      throw new Error('Invalid task criterion scope or identifier');
    }
    reviewerId ??= criterion.reviewerId;
    if (reviewerId !== criterion.reviewerId) throw new Error('Task requires one reviewer for all criteria');
    byId.set(criterion.id, criterion);
  }
  return task.criteriaIds.map(criterionId => {
    const criterion = byId.get(criterionId);
    if (!criterion) throw new Error('Task requires its complete criterion policy');
    return criterion;
  });
}

type ReferenceKey = [string, string, string, string, string];

function referenceKey(scope: TaskScope, taskId: string, referenceId: string): ReferenceKey {
  requireIds(taskId, referenceId);
  return [...scopeKey(scope), taskId, referenceId];
}

type TaskEvent = TaskTransitionEvent | { kind: 'task.created' };

function requireEventActor(event: TaskEvent, task: Task, actorId: string): void {
  if (event.kind === 'task.submitted' && actorId !== task.assigneeId) {
    throw new Error('Task submission actor does not match assignee');
  }
  if ((event.kind === 'task.completed' || event.kind === 'task.reopened') && actorId !== event.reviewerId) {
    throw new Error('Task review actor does not match reviewer');
  }
}

/** The caller may retry the whole transaction with the same mutation identifiers after contention clears. */
export class TeamCoordinatorBusyError extends Error {
  constructor(cause: Error) {
    super('Team Coordinator storage is busy', { cause });
    this.name = 'TeamCoordinatorBusyError';
  }
}

function coordinatorTaskTransaction<T>(db: Database, work: () => T): T {
  try {
    return sqliteTransaction(db, 'immediate', work);
  } catch (error) {
    if (error instanceof Error && 'code' in error && typeof error.code === 'string'
      && (error.code === 'SQLITE_BUSY' || error.code.startsWith('SQLITE_BUSY_'))) {
      throw new TeamCoordinatorBusyError(error);
    }
    throw error;
  }
}

export class TeamCoordinatorRepository {
  constructor(private readonly db: Database) {
    migrateCoordinatorSchema(db);
  }

  createProject(workspaceId: string, projectId: string): void {
    requireCoordinatorForeignKeys(this.db);
    requireIds(workspaceId, projectId);
    this.db.query('INSERT INTO tc_projects (workspace_id, project_id) VALUES (?, ?)').run(workspaceId, projectId);
  }

  createObjective(scope: TaskScope): void {
    requireCoordinatorForeignKeys(this.db);
    this.db.query(
      'INSERT INTO tc_objectives (workspace_id, project_id, objective_id) VALUES (?, ?, ?)',
    ).run(...scopeKey(scope));
  }

  getTask(scope: TaskScope, taskId: string): Task | null {
    requireIds(taskId);
    const key: [string, string, string, string] = [...scopeKey(scope), taskId];
    const row = this.db.query<Record<string, unknown>, typeof key>(`
      SELECT task_json FROM tc_tasks
      WHERE workspace_id = ? AND project_id = ? AND objective_id = ? AND task_id = ?
    `).get(...key);
    return row === null ? null : parseTask(JSON.parse(readSqliteText(row, 'task_json')));
  }

  getCriterion(scope: TaskScope, taskId: string, criterionId: string): Criterion | null {
    const row = this.db.query<Record<string, unknown>, ReferenceKey>(`
      SELECT criterion_json FROM tc_criteria
      WHERE workspace_id = ? AND project_id = ? AND objective_id = ? AND task_id = ? AND criterion_id = ?
    `).get(...referenceKey(scope, taskId, criterionId));
    return row === null ? null : parseCriterion(JSON.parse(readSqliteText(row, 'criterion_json')));
  }

  getEvidence(scope: TaskScope, taskId: string, evidenceId: string): EvidenceRef | null {
    const row = this.db.query<Record<string, unknown>, ReferenceKey>(`
      SELECT evidence_json FROM tc_evidence
      WHERE workspace_id = ? AND project_id = ? AND objective_id = ? AND task_id = ? AND evidence_id = ?
    `).get(...referenceKey(scope, taskId, evidenceId));
    return row === null ? null : parseEvidenceRef(JSON.parse(readSqliteText(row, 'evidence_json')));
  }

  /**
   * Inside a caller transaction the mutation and any exact replay are only staged.
   * The enclosing transaction decides durability; this method does not commit it.
   */
  commitTask(input: TaskMutation): TaskMutationResult {
    requireCoordinatorForeignKeys(this.db);
    requireIds(input.mutationId, input.actorId, input.outboxId);
    if (!isEpochMillis(input.occurredAt)) throw new TypeError('Invalid event timestamp');
    if (input.kind === 'create') {
      const task = parseTask(input.task);
      if (task.state !== 'proposed' || task.revision !== 0) throw new Error('Initial task must be proposed at revision 0');
      const criteria = criterionList(task, input.criteria);
      return this.persistMutation(task, task.id, input, null, { task, criteria });
    }
    if (input.kind === 'transition') {
      return this.persistMutation(input, input.taskId, input, parseTaskCommand(input.command), null);
    }
    throw new TypeError('Invalid task mutation kind');
  }

  private persistMutation(
    scope: TaskScope, taskId: string, metadata: MutationMetadata,
    command: TaskCommand | null, initial: InitialTask | null,
  ): TaskMutationResult {
    requireIds(taskId);
    const key = [...scopeKey(scope), taskId] as const;
    const input = initial ?? command;
    if (input === null) throw new Error('Invalid Team Coordinator mutation');
    const fingerprint = digest(input, metadata, key);
    const enclosingTransaction = this.db.inTransaction;
    return coordinatorTaskTransaction(this.db, () => {
      const existing = this.db.query<{ revision: number; input_digest: string }, [string, string]>(`
        SELECT revision, input_digest FROM tc_events WHERE workspace_id = ? AND event_id = ?
      `).get(scope.workspaceId, metadata.mutationId);
      if (existing !== null) {
        if (existing.input_digest !== fingerprint) throw new Error('Team Coordinator mutation conflict');
        return { status: enclosingTransaction ? 'staged_replay' : 'replayed', revision: existing.revision };
      }
      const { task, event } = initial === null
        ? this.transition(scope, taskId, command)
        : this.insertTask(initial);
      requireEventActor(event, task, metadata.actorId);
      if (command !== null) this.persistTransitionReferences(task, command);
      this.writeEventAndOutbox(task, metadata, fingerprint, event);
      return { status: enclosingTransaction ? 'staged' : 'committed', revision: task.revision };
    });
  }

  private transition(scope: TaskScope, taskId: string, command: TaskCommand | null): TaskTransition {
    const current = this.getTask(scope, taskId);
    if (!current || !command) throw new Error('Team Coordinator task not found');
    const transition = reduceTaskTransition(current, command);
    const next = transition.task;
    const changed = this.db.query(`
      UPDATE tc_tasks SET revision = ?, state = ?, task_json = ?
      WHERE workspace_id = ? AND project_id = ? AND objective_id = ? AND task_id = ? AND revision = ?
    `).run(next.revision, next.state, JSON.stringify(next), ...scopeKey(scope), taskId, current.revision);
    if (changed.changes !== 1) throw new Error('Team Coordinator revision conflict');
    return transition;
  }

  private insertTask({ task, criteria }: InitialTask): { task: Task; event: { kind: 'task.created' } } {
    this.db.query(`
      INSERT INTO tc_tasks (workspace_id, project_id, objective_id, task_id, revision, state, task_json)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(...scopeKey(task), task.id, task.revision, task.state, JSON.stringify(task));
    for (const criterion of criteria) {
      this.db.query(`
        INSERT INTO tc_criteria (workspace_id, project_id, objective_id, task_id, criterion_id, criterion_json)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(...referenceKey(task, task.id, criterion.id), JSON.stringify(criterion));
    }
    return { task, event: { kind: 'task.created' } };
  }

  private persistTransitionReferences(task: Task, command: TaskCommand): void {
    switch (command.kind) {
      case 'submit':
        this.recordEvidenceBatch(task, [command.claim]);
        break;
      case 'complete':
        for (const { criterion } of command.checks) this.requireCurrentCriterion(task, criterion);
        this.recordEvidenceBatch(task, command.checks.map(check => check.evidence));
        break;
      case 'reopen':
        this.requireCurrentCriterion(task, command.criterion);
        break;
    }
  }

  private requireCurrentCriterion(task: Task, raw: Criterion): void {
    const supplied = parseCriterion(raw);
    const current = this.getCriterion(task, task.id, supplied.id);
    if (current === null || JSON.stringify(current) !== JSON.stringify(supplied)) {
      throw new Error('Team Coordinator criterion policy conflict');
    }
  }

  private recordEvidenceBatch(task: Task, references: readonly EvidenceRef[]): void {
    const pending = new Map<string, EvidenceRef>();
    for (const evidence of references) {
      const prior = pending.get(evidence.id);
      if (prior && JSON.stringify(prior) !== JSON.stringify(evidence)) {
        throw new Error('Team Coordinator evidence reference conflict');
      }
      pending.set(evidence.id, evidence);
    }

    const visiting = new Set<string>();
    const write: (evidence: EvidenceRef) => void = evidence => {
      if (!pending.has(evidence.id)) return;
      if (visiting.has(evidence.id)) throw new Error('Missing or cyclic evidence predecessor');
      visiting.add(evidence.id);
      if (evidence.supersedesId !== undefined) {
        const predecessor = pending.get(evidence.supersedesId);
        if (predecessor !== undefined) write(predecessor);
        else if (!this.getEvidence(task, task.id, evidence.supersedesId)) {
          throw new Error('Missing or cyclic evidence predecessor');
        }
      }
      this.recordEvidence(task, evidence);
      visiting.delete(evidence.id);
      pending.delete(evidence.id);
    };
    for (const evidence of pending.values()) write(evidence);
  }

  private recordEvidence(task: Task, input: EvidenceRef): void {
    const evidence = parseEvidenceRef(input);
    const prior = this.getEvidence(task, task.id, evidence.id);
    const json = JSON.stringify(evidence);
    if (prior !== null) {
      if (JSON.stringify(prior) !== json) throw new Error('Team Coordinator evidence reference conflict');
      return;
    }
    this.db.query(`
      INSERT INTO tc_evidence (
        workspace_id, project_id, objective_id, task_id, evidence_id, observed_at, supersedes_id, evidence_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(...referenceKey(task, task.id, evidence.id), evidence.observedAt, evidence.supersedesId ?? null, json);
  }

  private writeEventAndOutbox(
    task: Task, metadata: MutationMetadata, fingerprint: string, event: TaskEvent,
  ): void {
    const key = [...scopeKey(task), task.id] as const;
    this.db.query(`
      INSERT INTO tc_events (
        workspace_id, project_id, objective_id, task_id, event_id, revision, schema_version,
        kind, actor_id, occurred_at, input_digest, event_json
      ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)
    `).run(...key, metadata.mutationId, task.revision, event.kind,
      metadata.actorId, metadata.occurredAt, fingerprint, JSON.stringify(event));
    this.db.query(`
      INSERT INTO tc_outbox (
        workspace_id, project_id, objective_id, task_id, event_id, outbox_id, state, due_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)
    `).run(...key, metadata.mutationId, metadata.outboxId, metadata.occurredAt);
  }
}
