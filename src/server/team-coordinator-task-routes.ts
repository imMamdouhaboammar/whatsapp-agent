import type { Context, Hono } from 'hono';
import { isTeamCoordinatorId } from '../agent/team-coordinator/contracts';
import {
  TEAM_TASK_READ_LIMIT, TeamTaskReadProjection, TeamTaskScopeUnavailable, type TeamTaskListCursor
} from '../agent/team-coordinator/task-read';
import type { TeamCoordinatorDigestRoutes } from './team-coordinator-routes';

const TASKS_PATH = '/api/team-coordinator/v1/tasks';
const MAX_QUERY_LENGTH = 512;
type View = 'list' | 'detail' | 'timeline';
const QUERY_FIELDS: Record<View, ReadonlySet<string>> = {
  list: new Set(['projectId', 'limit', 'afterObjectiveId', 'afterTaskId']),
  detail: new Set(['projectId']),
  timeline: new Set(['projectId', 'limit', 'afterRevision']),
};

interface ReadQuery { projectId: string; limit: number; after?: TeamTaskListCursor; afterRevision?: number }

function parseQuery(url: string, view: View): ReadQuery | undefined {
  const query = new URL(url);
  if (query.search.length > MAX_QUERY_LENGTH) return undefined;
  const fields = new Set<string>();
  for (const field of query.searchParams.keys()) {
    if (!QUERY_FIELDS[view].has(field) || fields.has(field)) return undefined;
    fields.add(field);
  }

  const projectId = query.searchParams.get('projectId');
  if (!isTeamCoordinatorId(projectId)) return undefined;
  const limitValue = query.searchParams.get('limit');
  if (limitValue !== null && !/^[1-9][0-9]?$/.test(limitValue)) return undefined;
  const limit = limitValue === null ? TEAM_TASK_READ_LIMIT : Number(limitValue);
  if (limit > TEAM_TASK_READ_LIMIT) return undefined;

  const afterObjectiveId = query.searchParams.get('afterObjectiveId');
  const afterTaskId = query.searchParams.get('afterTaskId');
  if (afterObjectiveId !== null || afterTaskId !== null) {
    if (!isTeamCoordinatorId(afterObjectiveId) || !isTeamCoordinatorId(afterTaskId)) return undefined;
    return { projectId, limit, after: { objectiveId: afterObjectiveId, taskId: afterTaskId } };
  }
  const cursor = query.searchParams.get('afterRevision');
  if (cursor === null) return { projectId, limit };
  if (!/^(?:0|[1-9][0-9]{0,15})$/.test(cursor) || !Number.isSafeInteger(Number(cursor))) return undefined;
  return { projectId, limit, afterRevision: Number(cursor) };
}

export function registerTeamTaskReadRoutes(
  app: Hono, isVerifiedDashboardOwner: (context: Context) => boolean, config?: TeamCoordinatorDigestRoutes,
): void {
  const projector = config && isTeamCoordinatorId(config.dashboardOwner.actorId)
    && isTeamCoordinatorId(config.dashboardOwner.workspaceId)
    ? new TeamTaskReadProjection(config.database, config.dashboardOwner, (scope, db) => config.canReadProject(scope, db))
    : undefined;

  function handle(view: View, c: Context, taskId?: string) {
    c.header('Cache-Control', 'no-store');
    if (!projector) return c.json({ error: 'TEAM_TASK_READ_UNAVAILABLE' }, 503);
    if (!isVerifiedDashboardOwner(c)) return c.json({ error: 'OWNER_AUTH_REQUIRED' }, 401);
    const query = parseQuery(c.req.url, view);
    if (!query || (view !== 'list' && !isTeamCoordinatorId(taskId))) {
      return c.json({ error: 'INVALID_TEAM_TASK_QUERY' }, 400);
    }

    try {
      const cutoffAt = Date.now();
      if (!taskId) return c.json(projector.list(query.projectId, cutoffAt, query.limit, query.after));
      return view === 'timeline'
        ? c.json(projector.timeline(query.projectId, taskId, cutoffAt, query.limit, query.afterRevision))
        : c.json(projector.detail(query.projectId, taskId, cutoffAt));
    } catch (error: unknown) {
      return error instanceof TeamTaskScopeUnavailable
        ? c.json({ error: 'TEAM_TASK_NOT_FOUND' }, 404)
        : c.json({ error: 'TEAM_TASK_READ_UNAVAILABLE' }, 503);
    }
  }

  app.get(TASKS_PATH, c => handle('list', c));
  app.get(TASKS_PATH + '/:taskId', c => handle('detail', c, c.req.param('taskId')));
  app.get(TASKS_PATH + '/:taskId/timeline', c => handle('timeline', c, c.req.param('taskId')));
}
