import type { Database } from 'bun:sqlite';
import { isEpochMillis, isTeamCoordinatorId, parseTask, type Task, type TaskScope } from './contracts';
import { digestTaskKey, substantiateTask } from './reporting-evidence';
import { readChoice, sqliteTransaction } from '../../domain/sqlite-values';

export interface TeamTaskListCursor { objectiveId: string; taskId: string }
type OwnerProject = Readonly<Pick<TaskScope, 'workspaceId' | 'projectId'> & { actorId: string }>;
type DashboardOwner = Omit<OwnerProject, 'projectId'>;
type ProjectGrant = (scope: OwnerProject, db: Database) => boolean;

interface TaskRow { task_id: string; objective_id: string; revision: number; state: string; task_json: string }
interface EventRow { event_id: string; revision: number; kind: string; occurred_at: number; schema_version: number }

const EVENT_KINDS = [
  'task.created', 'task.assigned', 'task.started', 'task.submitted', 'task.completed', 'task.reopened', 'task.cancelled'
] as const;

export const TEAM_TASK_READ_LIMIT = 20;

export class TeamTaskScopeUnavailable extends Error {
  constructor() {
    super('Task read scope unavailable');
  }
}

function projectTask(row: TaskRow, scope: OwnerProject): Task {
  const task = parseTask(JSON.parse(row.task_json) as unknown);
  if (task.workspaceId !== scope.workspaceId || task.projectId !== scope.projectId || task.objectiveId !== row.objective_id
    || task.id !== row.task_id || task.state !== row.state || task.revision !== row.revision) {
    throw new Error('Inconsistent task projection');
  }
  return task;
}

function summarize(task: Task, cutoffAt: number) {
  return {
    taskId: task.id, objectiveId: task.objectiveId, state: task.state, health: task.health,
    revision: task.revision, dueAt: task.dueAt, zone: task.zone, criterionCount: task.criteriaIds.length,
    overdue: task.state !== 'completed' && task.state !== 'cancelled' && task.dueAt !== null && task.dueAt < cutoffAt,
  };
}

function timelineEvent(row: EventRow, cutoffAt: number) {
  if (row.schema_version !== 1 || !isTeamCoordinatorId(row.event_id) || !Number.isSafeInteger(row.revision)
    || row.revision < 0 || !isEpochMillis(row.occurred_at) || row.occurred_at > cutoffAt) {
    throw new Error('Inconsistent timeline projection');
  }
  return {
    eventId: row.event_id, revision: row.revision, kind: readChoice(row.kind, EVENT_KINDS, 'task event kind'),
    occurredAt: row.occurred_at,
  };
}

export class TeamTaskReadProjection {
  private readonly owner: DashboardOwner;

  constructor(private readonly db: Database, owner: DashboardOwner, private readonly canReadProject: ProjectGrant) {
    this.owner = Object.freeze({ actorId: owner.actorId, workspaceId: owner.workspaceId });
  }

  list(projectId: string, cutoffAt: number, limit = TEAM_TASK_READ_LIMIT, after?: TeamTaskListCursor) {
    if (after && (!isTeamCoordinatorId(after.objectiveId) || !isTeamCoordinatorId(after.taskId))) {
      throw new TypeError('Invalid task read cursor');
    }
    return this.read(projectId, cutoffAt, limit, (scope) => {
      const rows = this.db.query<TaskRow, [string, string, string, string, number]>(`
        SELECT task_id, objective_id, revision, state, task_json FROM tc_tasks
        WHERE workspace_id = ? AND project_id = ? AND (objective_id, task_id) > (?, ?)
        ORDER BY objective_id, task_id LIMIT ?
      `).all(scope.workspaceId, scope.projectId, after?.objectiveId ?? '', after?.taskId ?? '', limit + 1);
      const tasks = rows.slice(0, limit).map(row => summarize(projectTask(row, scope), cutoffAt));
      const tail = tasks.at(-1);
      const nextCursor = rows.length > limit && tail ? { objectiveId: tail.objectiveId, taskId: tail.taskId } : null;
      return { projectId, cutoffAt, tasks, nextCursor };
    });
  }

  detail(projectId: string, taskId: string, cutoffAt: number) {
    return this.read(projectId, cutoffAt, 1, (scope) => {
      const task = this.readTask(scope, taskId);
      return {
        projectId, cutoffAt, ...summarize(task, cutoffAt), ...substantiateTask(this.db, task, cutoffAt)
      };
    });
  }

  timeline(projectId: string, taskId: string, cutoffAt: number, limit = TEAM_TASK_READ_LIMIT, afterRevision = -1) {
    if (!Number.isSafeInteger(afterRevision) || afterRevision < -1) throw new TypeError('Invalid timeline cursor');
    return this.read(projectId, cutoffAt, limit, (scope) => {
      const task = this.readTask(scope, taskId);
      const rows = this.db.query<EventRow, [string, string, string, string, number, number, number]>(`
        SELECT event_id, revision, kind, occurred_at, schema_version FROM tc_events
        WHERE workspace_id = ? AND project_id = ? AND objective_id = ? AND task_id = ?
          AND revision > ? AND revision <= ?
        ORDER BY revision LIMIT ?
      `).all(...digestTaskKey(task), afterRevision, task.revision, limit + 1);
      // Revisions order commits, not clocks. Never advance a cursor past an earlier invisible revision.
      const barrier = rows.findIndex(row => {
        if (!isEpochMillis(row.occurred_at)) throw new Error('Inconsistent timeline timestamp');
        return row.occurred_at > cutoffAt;
      });
      const blockedByCutoff = barrier !== -1;
      const visibleCount = blockedByCutoff ? barrier : rows.length;
      const events = rows.slice(0, Math.min(visibleCount, limit)).map(row => timelineEvent(row, cutoffAt));
      const lastSafeRevision = events.at(-1)?.revision ?? afterRevision;
      const nextCursor = (visibleCount > limit || blockedByCutoff) && lastSafeRevision >= 0
        ? { revision: lastSafeRevision } : null;
      return { projectId, taskId, cutoffAt, revision: task.revision, events, nextCursor, blockedByCutoff };
    });
  }

  private readTask(scope: OwnerProject, taskId: string): Task {
    if (!isTeamCoordinatorId(taskId)) throw new TypeError('Invalid task read id');
    const row = this.db.query<TaskRow, [string, string, string]>(`
      SELECT task_id, objective_id, revision, state, task_json FROM tc_tasks
      WHERE workspace_id = ? AND project_id = ? AND task_id = ?
    `).get(scope.workspaceId, scope.projectId, taskId);
    if (!row) throw new TeamTaskScopeUnavailable();
    return projectTask(row, scope);
  }

  private read<T>(projectId: string, cutoffAt: number, limit: number, work: (scope: OwnerProject) => T): T {
    if (![this.owner.actorId, this.owner.workspaceId, projectId].every(isTeamCoordinatorId)
      || !isEpochMillis(cutoffAt) || !Number.isInteger(limit) || limit < 1 || limit > TEAM_TASK_READ_LIMIT) {
      throw new TypeError('Invalid task read scope');
    }
    return sqliteTransaction(this.db, 'deferred', () => {
      const scope = Object.freeze({ ...this.owner, projectId });
      const grant: unknown = this.canReadProject(scope, this.db);
      if (grant !== true || this.db.query('SELECT 1 FROM tc_projects WHERE workspace_id = ? AND project_id = ?')
        .get(scope.workspaceId, scope.projectId) === null) throw new TeamTaskScopeUnavailable();
      return work(scope);
    });
  }
}
