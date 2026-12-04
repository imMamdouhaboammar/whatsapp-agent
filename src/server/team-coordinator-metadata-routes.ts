import type { Database } from 'bun:sqlite';
import type { Context, Hono } from 'hono';
import { isTeamCoordinatorId } from '../agent/team-coordinator/contracts';
import { sqliteTransaction } from '../domain/sqlite-values';

type DashboardOwner = Readonly<{ workspaceId: string; actorId: string }>;
type OwnerProject = DashboardOwner & Readonly<{ projectId: string }>;

export interface TeamCoordinatorMetadataRoutes {
  readonly database: Database;
  /** Host mapping for the owner verified by registerDashboardAuth. */
  readonly dashboardOwner: DashboardOwner;
  /** Check the current exact-project grant on the supplied SQLite snapshot. */
  readonly canReadProject: (scope: OwnerProject, db: Database) => boolean;
}

const PREFIX = '/api/team-coordinator/v1';
const MAX_QUERY_LENGTH = 512;
const MAX_PAGE = 20;
const OBJECTIVE_FIELDS = new Set(['projectId', 'limit', 'afterObjectiveId']);

function parseQuery(url: string, objectives: boolean) {
  const query = new URL(url);
  if (query.search.length > MAX_QUERY_LENGTH) return undefined;
  const seen = new Set<string>();
  for (const field of query.searchParams.keys()) {
    if (seen.has(field) || !(objectives ? OBJECTIVE_FIELDS.has(field) : field === 'projectId')) return undefined;
    seen.add(field);
  }
  const projectId = query.searchParams.get('projectId');
  const after = query.searchParams.get('afterObjectiveId');
  const limit = query.searchParams.get('limit');
  if (!isTeamCoordinatorId(projectId) || (after !== null && !isTeamCoordinatorId(after))
    || (limit !== null && !/^(?:[1-9]|1[0-9]|20)$/.test(limit))) return undefined;
  return { projectId, after, limit: limit === null ? MAX_PAGE : Number(limit) };
}

function listObjectives(db: Database, scope: OwnerProject, after: string | null, limit: number) {
  const key = [scope.workspaceId, scope.projectId] as const;
  if (after !== null && !db.query(`
    SELECT 1 FROM tc_objectives WHERE workspace_id=? AND project_id=? AND objective_id=?
  `).get(...key, after)) return undefined;

  type ObjectiveRow = { objective_id: string };
  const rows = after === null
    ? db.query<ObjectiveRow, [string, string, number]>(`
      SELECT objective_id FROM tc_objectives WHERE workspace_id=? AND project_id=?
      ORDER BY objective_id LIMIT ?
    `).all(...key, limit + 1)
    : db.query<ObjectiveRow, [string, string, string, number]>(`
      SELECT objective_id FROM tc_objectives WHERE workspace_id=? AND project_id=? AND objective_id>?
      ORDER BY objective_id LIMIT ?
    `).all(...key, after, limit + 1);
  if (rows.some(row => !isTeamCoordinatorId(row.objective_id))) throw new Error('Invalid objective metadata');
  return {
    objectives: rows.slice(0, limit).map(row => ({ id: row.objective_id })),
    nextCursor: rows.length > limit ? rows[limit - 1]?.objective_id ?? null : null,
  };
}

/** Optional read-only routes; no app mounting or claim about global runtime capabilities. */
export function registerTeamCoordinatorMetadataRoutes(
  app: Hono,
  isVerifiedDashboardOwner: (context: Context) => boolean,
  configuration?: TeamCoordinatorMetadataRoutes,
): void {
  const config = configuration && Object.freeze({ ...configuration });
  const owner = config && Object.freeze({ ...config.dashboardOwner });
  const ready = owner && isTeamCoordinatorId(owner.actorId) && isTeamCoordinatorId(owner.workspaceId);

  const handle = (objectives: boolean) => (c: Context) => {
    c.header('Cache-Control', 'no-store');
    if (!config || !owner || !ready) return c.json({ error: 'TEAM_METADATA_UNAVAILABLE' }, 503);
    if (!isVerifiedDashboardOwner(c)) return c.json({ error: 'OWNER_AUTH_REQUIRED' }, 401);

    const query = parseQuery(c.req.url, objectives);
    if (!query) return c.json({ error: 'INVALID_TEAM_METADATA_QUERY' }, 400);
    try {
      const data = sqliteTransaction(config.database, 'deferred', () => {
        const scope = Object.freeze({ ...owner, projectId: query.projectId });
        if (!Object.is(config.canReadProject(scope, config.database), true)
          || !config.database.query('SELECT 1 FROM tc_projects WHERE workspace_id=? AND project_id=?')
            .get(scope.workspaceId, scope.projectId)) return undefined;
        const page = listObjectives(config.database, scope, query.after, objectives ? query.limit : 1);
        if (!page) return undefined;
        // Reports support at this metadata boundary, not at the sender or elsewhere in the app.
        return objectives ? page : { objectives: true, liveEffects: false };
      });
      return data ? c.json(data) : c.json({ error: 'TEAM_METADATA_NOT_FOUND' }, 404);
    } catch {
      return c.json({ error: 'TEAM_METADATA_UNAVAILABLE' }, 503);
    }
  };
  app.get(`${PREFIX}/objectives`, handle(true));
  app.get(`${PREFIX}/capabilities`, handle(false));
}
