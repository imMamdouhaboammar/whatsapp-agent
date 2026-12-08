import type { Context, Hono } from 'hono';
import { isTeamCoordinatorId } from '../agent/team-coordinator/contracts';
import { sqliteTransaction } from '../domain/sqlite-values';
import type { TeamCoordinatorMetadataRoutes } from './team-coordinator-metadata-routes';

export interface TeamCoordinatorProjectRoutes extends TeamCoordinatorMetadataRoutes {
  /** Explicit installed-project candidates for this dashboard owner, not a grant by itself. */
  readonly candidateProjectIds?: readonly string[];
  /** Trusted persisted owner catalog; returns an ACL-filtered page inside this read transaction. */
  readonly readProjectPage?: (owner: DashboardOwner, db: TeamCoordinatorMetadataRoutes['database'], after: string | null, limit: number) => ProjectCatalogPage | undefined;
}

const PATH = '/api/team-coordinator/v1/projects';
const MAX_CANDIDATES = 100;
const MAX_PAGE = 20;
const MAX_QUERY_LENGTH = 512;
const QUERY_FIELDS = new Set(['limit', 'afterProjectId']);
type DashboardOwner = TeamCoordinatorMetadataRoutes['dashboardOwner'];
interface ProjectCatalogPage { projects: { id: string; name?: string }[]; nextCursor: string | null }

function candidates(input: readonly string[] | undefined): readonly string[] | undefined {
  if (!Array.isArray(input) || input.length > MAX_CANDIDATES) return undefined;
  const ids = [...input];
  return ids.every(isTeamCoordinatorId) ? Object.freeze([...new Set(ids)].toSorted()) : undefined;
}

function parseQuery(url: string) {
  const query = new URL(url);
  if (query.search.length > MAX_QUERY_LENGTH) return undefined;
  const seen = new Set<string>();
  for (const field of query.searchParams.keys()) {
    if (!QUERY_FIELDS.has(field) || seen.has(field)) return undefined;
    seen.add(field);
  }
  const afterProjectId = query.searchParams.get('afterProjectId');
  const limit = query.searchParams.get('limit');
  if ((afterProjectId !== null && !isTeamCoordinatorId(afterProjectId))
    || (limit !== null && !/^(?:[1-9]|1[0-9]|20)$/.test(limit))) return undefined;
  return { afterProjectId, limit: limit === null ? MAX_PAGE : Number(limit) };
}

function catalog(
  config: TeamCoordinatorProjectRoutes, owner: DashboardOwner, installed: readonly string[] | undefined,
  afterProjectId: string | null, limit: number,
) {
  return sqliteTransaction(config.database, 'deferred', () => {
    const exists = config.database.query('SELECT 1 FROM tc_projects WHERE workspace_id=? AND project_id=?');
    const authorized = (projectId: string) => {
      const scope = Object.freeze({ ...owner, projectId });
      return exists.get(scope.workspaceId, scope.projectId) !== null
        && Object.is(config.canReadProject(scope, config.database), true);
    };

    if (config.readProjectPage) {
      if (afterProjectId !== null && !authorized(afterProjectId)) return undefined;
      const page = config.readProjectPage(owner, config.database, afterProjectId, limit);
      if (!page) return undefined;
      let previous = afterProjectId ?? '';
      if (page.projects.length > limit || (page.nextCursor !== null && page.nextCursor !== page.projects.at(-1)?.id)) {
        throw new Error('Invalid project catalog page');
      }
      for (const project of page.projects) {
        if (!isTeamCoordinatorId(project.id) || project.id <= previous || !authorized(project.id)) {
          throw new Error('Invalid project catalog entry');
        }
        previous = project.id;
      }
      return page;
    }
    if (!installed) return undefined;
    let start = 0;
    if (afterProjectId !== null) {
      const cursor = installed.indexOf(afterProjectId);
      if (cursor === -1 || !authorized(afterProjectId)) return undefined;
      start = cursor + 1;
    }
    const visible: string[] = [];
    for (const projectId of installed.slice(start)) {
      if (authorized(projectId)) visible.push(projectId);
      if (visible.length > limit) break;
    }
    const projects = visible.slice(0, limit).map(id => ({ id }));
    return { projects, nextCursor: visible.length > limit ? projects.at(-1)?.id ?? null : null };
  });
}

/** Default-disabled catalog for a configured owner; registration is intentionally explicit. */
export function registerTeamCoordinatorProjectRoutes(
  app: Hono, isVerifiedDashboardOwner: (context: Context) => boolean, configuration?: TeamCoordinatorProjectRoutes,
): void {
  const config = configuration && Object.freeze({ ...configuration });
  const owner = config && Object.freeze({
    actorId: config.dashboardOwner.actorId, workspaceId: config.dashboardOwner.workspaceId,
  });
  const installed = config && candidates(config.candidateProjectIds);
  const ready = owner && isTeamCoordinatorId(owner.actorId) && isTeamCoordinatorId(owner.workspaceId);

  app.get(PATH, (c) => {
    c.header('Cache-Control', 'no-store');
    if (!config || !owner || (!installed && !config.readProjectPage) || !ready) return c.json({ error: 'TEAM_PROJECTS_UNAVAILABLE' }, 503);
    if (!isVerifiedDashboardOwner(c)) return c.json({ error: 'OWNER_AUTH_REQUIRED' }, 401);
    const query = parseQuery(c.req.url);
    if (!query) return c.json({ error: 'INVALID_TEAM_PROJECTS_QUERY' }, 400);
    try {
      const result = catalog(config, owner, installed, query.afterProjectId, query.limit);
      return result ? c.json(result) : c.json({ error: 'TEAM_PROJECTS_NOT_FOUND' }, 404);
    } catch {
      return c.json({ error: 'TEAM_PROJECTS_UNAVAILABLE' }, 503);
    }
  });
}
