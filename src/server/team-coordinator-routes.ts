import type { Database } from 'bun:sqlite';
import type { Context, Hono } from 'hono';
import { isTeamCoordinatorId } from '../agent/team-coordinator/contracts';
import { ExecutiveDigestProjection } from '../agent/team-coordinator/reporting';
import { registerTeamTaskReadRoutes } from './team-coordinator-task-routes';

type DashboardOwner = Readonly<{ actorId: string; workspaceId: string }>;
type OwnerProject = DashboardOwner & Readonly<{ projectId: string }>;

export interface TeamCoordinatorDigestRoutes {
  readonly database: Database;
  /** Host-configured mapping from this dashboard's verified credential to one coordinator owner. */
  readonly dashboardOwner: DashboardOwner;
  /** Must consult the authoritative grant for the exact scope, inside the projection read transaction. */
  readonly canReadProject: (scope: OwnerProject, database: Database) => boolean;
}

const DIGEST_PATH = '/api/team-coordinator/v1/digest';
const MAX_QUERY_LENGTH = 512;
const QUERY_FIELDS = new Set(['projectId', 'limit', 'afterObjectiveId', 'afterTaskId']);

function parseQuery(url: string) {
  const query = new URL(url);
  if (query.search.length > MAX_QUERY_LENGTH) return undefined;
  const fields = new Set<string>();
  for (const field of query.searchParams.keys()) {
    if (!QUERY_FIELDS.has(field) || fields.has(field)) return undefined;
    fields.add(field);
  }

  const projectId = query.searchParams.get('projectId');
  if (!isTeamCoordinatorId(projectId)) return undefined;
  const limitValue = query.searchParams.get('limit');
  if (limitValue !== null && !/^(?:[1-9]|1[0-9]|20)$/.test(limitValue)) return undefined;
  const limit = limitValue === null ? undefined : Number(limitValue);
  const objectiveId = query.searchParams.get('afterObjectiveId');
  const taskId = query.searchParams.get('afterTaskId');
  if (objectiveId === null && taskId === null) {
    return { projectId, limit };
  }
  if (!isTeamCoordinatorId(objectiveId) || !isTeamCoordinatorId(taskId)) return undefined;
  return { projectId, limit, after: { objectiveId, taskId } };
}

export function registerTeamCoordinatorRoutes(
  app: Hono,
  isVerifiedDashboardOwner: (context: Context) => boolean,
  config?: TeamCoordinatorDigestRoutes,
): void {
  registerTeamTaskReadRoutes(app, isVerifiedDashboardOwner, config);
  const owner = config && Object.freeze({ ...config.dashboardOwner });
  const projector = config && owner && isTeamCoordinatorId(owner.actorId) && isTeamCoordinatorId(owner.workspaceId)
    ? new ExecutiveDigestProjection(config.database, (scope, db) => {
      if (scope.workspaceId !== owner.workspaceId) return undefined;
      const grant = Object.freeze({ ...scope, actorId: owner.actorId });
      const decision: unknown = config.canReadProject(grant, db);
      return decision === true ? { ...grant, role: 'owner' } : undefined;
    })
    : undefined;

  app.get(DIGEST_PATH, (c) => {
    c.header('Cache-Control', 'no-store');
    if (!projector || !owner) return c.json({ error: 'TEAM_DIGEST_UNAVAILABLE' }, 503);
    if (!isVerifiedDashboardOwner(c)) return c.json({ error: 'OWNER_AUTH_REQUIRED' }, 401);

    const query = parseQuery(c.req.url);
    if (!query) return c.json({ error: 'INVALID_TEAM_DIGEST_QUERY' }, 400);
    try {
      return c.json(projector.read({ ...query, workspaceId: owner.workspaceId }, Date.now()));
    } catch (error: unknown) {
      // The projection deliberately does not distinguish an absent project from a denied scope.
      return error instanceof Error && error.message === 'Digest unavailable'
        ? c.json({ error: 'TEAM_DIGEST_NOT_FOUND' }, 404)
        : c.json({ error: 'TEAM_DIGEST_UNAVAILABLE' }, 503);
    }
  });
}
