import type { Database } from 'bun:sqlite';
import type { Context, Hono } from 'hono';
import { isTeamCoordinatorId } from '../agent/team-coordinator/contracts';
import { sqliteTransaction } from '../domain/sqlite-values';
import type { TeamCoordinatorMetadataRoutes } from './team-coordinator-metadata-routes';

const PATH = '/api/team-coordinator/v1/members';
const MAX_QUERY_LENGTH = 512;
const MAX_PAGE = 20;
const QUERY_FIELDS = new Set(['projectId', 'limit', 'afterMemberId']);

interface EnrollmentRow { member_id: string; revision: number; active: number }

function parseQuery(url: string) {
  const query = new URL(url);
  if (query.search.length > MAX_QUERY_LENGTH) return undefined;
  const seen = new Set<string>();
  for (const field of query.searchParams.keys()) {
    if (!QUERY_FIELDS.has(field) || seen.has(field)) return undefined;
    seen.add(field);
  }

  const projectId = query.searchParams.get('projectId');
  const afterMemberId = query.searchParams.get('afterMemberId');
  const limit = query.searchParams.get('limit');
  if (!isTeamCoordinatorId(projectId) || (afterMemberId !== null && !isTeamCoordinatorId(afterMemberId))
    || (limit !== null && !/^(?:[1-9]|1[0-9]|20)$/.test(limit))) return undefined;
  return { projectId, afterMemberId, limit: limit === null ? MAX_PAGE : Number(limit) };
}

function roster(db: Database, workspaceId: string, projectId: string, afterMemberId: string | null, limit: number) {
  const scope = [workspaceId, projectId] as const;
  if (afterMemberId !== null && db.query(`
    SELECT 1 FROM tc_enrollments WHERE workspace_id=? AND project_id=? AND member_id=? LIMIT 1
  `).get(...scope, afterMemberId) === null) return undefined;

  // Bound distinct member IDs first; then read only each ID's latest persisted enrollment metadata.
  const rows = db.query<EnrollmentRow, [string, string, string, number, string, string]>(`
    WITH member_page AS (
      SELECT DISTINCT member_id FROM tc_enrollments
      WHERE workspace_id=? AND project_id=? AND member_id>?
      ORDER BY member_id LIMIT ?
    )
    SELECT e.member_id, e.revision, e.active
    FROM member_page p JOIN tc_enrollments e ON e.member_id=p.member_id
      AND e.workspace_id=? AND e.project_id=? AND e.revision=(
        SELECT MAX(revision) FROM tc_enrollments
        WHERE workspace_id=e.workspace_id AND project_id=e.project_id AND member_id=e.member_id
      )
    ORDER BY e.member_id
  `).all(...scope, afterMemberId ?? '', limit + 1, ...scope);
  const members = rows.slice(0, limit).map((row) => {
    if (!isTeamCoordinatorId(row.member_id) || !Number.isSafeInteger(row.revision) || row.revision < 1
      || (row.active !== 0 && row.active !== 1)) throw new Error('Invalid coordinator enrollment metadata');
    return { memberId: row.member_id, revision: row.revision, revoked: row.active === 0 };
  });
  return { members, nextCursor: rows.length > limit ? members.at(-1)?.memberId ?? null : null };
}

/** Read-only roster metadata. No app mounting, identity details, or claim of send eligibility. */
export function registerTeamCoordinatorMemberRoutes(
  app: Hono, isVerifiedDashboardOwner: (context: Context) => boolean, configuration?: TeamCoordinatorMetadataRoutes,
): void {
  const config = configuration && Object.freeze({ ...configuration });
  const owner = config && Object.freeze({ ...config.dashboardOwner });
  const ready = owner && isTeamCoordinatorId(owner.actorId) && isTeamCoordinatorId(owner.workspaceId);

  app.get(PATH, (c) => {
    c.header('Cache-Control', 'no-store');
    if (!config || !owner || !ready) return c.json({ error: 'TEAM_MEMBERS_UNAVAILABLE' }, 503);
    if (!isVerifiedDashboardOwner(c)) return c.json({ error: 'OWNER_AUTH_REQUIRED' }, 401);
    const query = parseQuery(c.req.url);
    if (!query) return c.json({ error: 'INVALID_TEAM_MEMBERS_QUERY' }, 400);
    try {
      const result = sqliteTransaction(config.database, 'deferred', () => {
        const scope = Object.freeze({ ...owner, projectId: query.projectId });
        if (!Object.is(config.canReadProject(scope, config.database), true)
          || config.database.query('SELECT 1 FROM tc_projects WHERE workspace_id=? AND project_id=?')
            .get(scope.workspaceId, scope.projectId) === null) return undefined;
        return roster(config.database, scope.workspaceId, scope.projectId, query.afterMemberId, query.limit);
      });
      return result ? c.json(result) : c.json({ error: 'TEAM_MEMBERS_NOT_FOUND' }, 404);
    } catch {
      return c.json({ error: 'TEAM_MEMBERS_UNAVAILABLE' }, 503);
    }
  });
}
