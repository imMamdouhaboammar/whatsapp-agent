import type { Database } from 'bun:sqlite';
import { sqliteTransaction } from '../../domain/sqlite-values';
import { isEpochMillis, isTeamCoordinatorId, parseTask, type Task, type TaskScope } from './contracts';
import { digestTaskKey, substantiateTask } from './reporting-evidence';

type ProjectScope = Pick<TaskScope, 'workspaceId' | 'projectId'>;
interface Cursor { objectiveId: string; taskId: string }
interface DigestRequest extends ProjectScope { after?: Cursor | null; limit?: number }
interface OwnerScope extends ProjectScope { actorId: string; role: 'owner' | 'participant' | 'coordinator' }
/** Resolves current role and exact project for the verified host principal, never request/body identity. */
export type ResolveDigestOwner = (scope: Readonly<ProjectScope>, db: Database) => OwnerScope | undefined;

const MAX_PAGE = 20;
const MAX_ADJACENT = 5;
const unavailable = () => new Error('Digest unavailable');
type SourceAvailability = 'available' | 'unavailable';
interface Paged<T> { items: T[]; hasMore: boolean }
interface DigestDependency { dependencyId: string; state: 'requested' | 'available' | 'received' | 'verified' }
/** A pending queue reference, not a live TC10 eligibility decision. */
interface DigestDecision { approvalId: string; proposedAt: number; expiresAt: number; eligibility: 'unknown' }
interface TaskRow { task_id: string; objective_id: string; revision: number; state: string; task_json: string }

function paged<T>(rows: T[]): Paged<T> {
  return { items: rows.slice(0, MAX_ADJACENT), hasMore: rows.length > MAX_ADJACENT };
}

function isOpen(task: Task): boolean {
  return task.state !== 'completed' && task.state !== 'cancelled';
}

/** Current authorized SQLite projection only; this neither writes data nor builds artifact links. */
export class ExecutiveDigestProjection {
  constructor(private readonly db: Database, private readonly resolveOwner: ResolveDigestOwner) {}

  read(request: DigestRequest, now: number) {
    const { workspaceId, projectId, after, limit = MAX_PAGE } = request;
    if (![workspaceId, projectId].every(isTeamCoordinatorId) || !isEpochMillis(now) || !Number.isInteger(limit)
      || limit < 1 || limit > MAX_PAGE || (after && ![after.objectiveId, after.taskId].every(isTeamCoordinatorId))) {
      throw unavailable();
    }
    return sqliteTransaction(this.db, 'deferred', () => {
      const scope = Object.freeze({ workspaceId, projectId });
      const owner = this.resolveOwner(scope, this.db);
      if (owner?.role !== 'owner' || owner.workspaceId !== workspaceId || owner.projectId !== projectId
        || !isTeamCoordinatorId(owner.actorId)
        || this.db.query('SELECT 1 FROM tc_projects WHERE workspace_id = ? AND project_id = ?').get(workspaceId, projectId) === null) {
        throw unavailable();
      }
      const sources = { dependencies: this.source('tc_dependencies'), approvals: this.source('tc_approvals') };
      const rows = this.db.query<TaskRow, [string, string, string, string, number]>(`
        SELECT task_id, objective_id, revision, state, task_json FROM tc_tasks
        WHERE workspace_id = ? AND project_id = ? AND (objective_id, task_id) > (?, ?)
        ORDER BY objective_id, task_id LIMIT ?
      `).all(workspaceId, projectId, after?.objectiveId ?? '', after?.taskId ?? '', limit + 1);
      const visible = rows.slice(0, limit);
      const tasks = visible.map(row => {
        const task = parseTask(JSON.parse(row.task_json) as unknown);
        if (task.workspaceId !== workspaceId || task.projectId !== projectId || task.objectiveId !== row.objective_id
          || task.id !== row.task_id || task.state !== row.state || task.revision !== row.revision) throw unavailable();
        return this.project(task, now, sources);
      });
      const last = visible.at(-1);
      const nextCursor = rows.length > limit && last ? { objectiveId: last.objective_id, taskId: last.task_id } : null;
      return {
        workspaceId, projectId, cutoffAt: now, sources, tasks, nextCursor,
        counts: {
          basis: 'page' as const, onPage: tasks.length,
          reviewedComplete: tasks.filter(task => task.substantiation === 'reviewed_complete').length,
          selfAttestedComplete: tasks.filter(task => task.substantiation === 'self_attested_complete').length,
          participantClaims: tasks.filter(task => task.substantiation === 'participant_claim').length,
          unknown: tasks.filter(task => task.substantiation === 'unknown').length,
          overdueOpen: tasks.filter(task => task.overdue).length,
        },
      };
    });
  }

  private source(table: 'tc_dependencies' | 'tc_approvals'): SourceAvailability {
    return this.db.query("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?")
      .get(table) === null ? 'unavailable' : 'available';
  }

  private project(task: Task, now: number, sources: { dependencies: SourceAvailability; approvals: SourceAvailability }) {
    const evidence = substantiateTask(this.db, task, now);
    const dependencies = sources.dependencies === 'available' ? this.dependencies(task) : null;
    const blocker = dependencies?.items.some(item => item.state !== 'verified') ? 'dependency_pending' as const
      : task.health === 'blocked' ? 'reported_reason_unknown' as const : null;
    return {
      taskId: task.id, objectiveId: task.objectiveId, state: task.state, health: task.health, dueAt: task.dueAt,
      overdue: isOpen(task) && task.dueAt !== null && task.dueAt < now, blocker, ...evidence, dependencies,
      decisions: sources.approvals === 'available'
        ? isOpen(task) ? this.pendingDecisions(task, now) : { items: [], hasMore: false } : null,
    };
  }

  private dependencies(task: Task): Paged<DigestDependency> {
    return paged(this.db.query<DigestDependency, [string, string, string, string, number]>(`
      SELECT dependency_id AS dependencyId, state FROM tc_dependencies
      WHERE workspace_id = ? AND project_id = ? AND objective_id = ? AND downstream_task_id = ?
      ORDER BY state, dependency_id LIMIT ?
    `).all(...digestTaskKey(task), MAX_ADJACENT + 1));
  }

  private pendingDecisions(task: Task, now: number): Paged<DigestDecision> {
    return paged(this.db.query<DigestDecision, [string, string, string, string, number, number, number]>(`
      SELECT approval_id AS approvalId, proposed_at AS proposedAt, expires_at AS expiresAt,
        'unknown' AS eligibility FROM tc_approvals a
      WHERE workspace_id = ? AND project_id = ? AND objective_id = ? AND task_id = ?
        AND resolution IS NULL AND proposed_at <= ? AND expires_at > ?
        AND NOT EXISTS (
          SELECT 1 FROM tc_approvals n WHERE n.workspace_id = a.workspace_id AND n.source_id = a.source_id
            AND n.source_revision > a.source_revision
        )
      ORDER BY proposed_at, approval_id LIMIT ?
    `).all(...digestTaskKey(task), now, now, MAX_ADJACENT + 1));
  }
}
