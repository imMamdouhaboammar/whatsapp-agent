import type { Database } from 'bun:sqlite';
import type { Context, Hono } from 'hono';
import type { TeamApprovalStore } from '../agent/team-coordinator/approval-store';
import { isEpochMillis, isTeamCoordinatorId } from '../agent/team-coordinator/contracts';
import type { TeamCoordinatorApprovalRoutes } from './team-coordinator-approval-routes';

type OwnerProject = TeamCoordinatorApprovalRoutes['dashboardOwner'] & Readonly<{ projectId: string }>;

export interface TeamCoordinatorApprovalPreviewRoutes {
  /** Existing authoritative store; preview registration never initializes or migrates it. */
  readonly store: TeamApprovalStore;
  readonly dashboardOwner: TeamCoordinatorApprovalRoutes['dashboardOwner'];
  readonly now?: () => number;
  /** Consult the current project ACL on the store's read snapshot. */
  readonly canReadProject: (scope: OwnerProject, db: Database) => boolean;
  /** Resolve the original proposal and current facts, not a reconstructed draft or raw inbox message. */
  readonly resolveApproval: TeamCoordinatorApprovalRoutes['resolveApproval'];
}

const PATH = '/api/team-coordinator/v1/approvals/:id';
const MAX_QUERY_LENGTH = 512;

function readProjectId(url: string): string | undefined {
  const query = new URL(url);
  if (query.search.length > MAX_QUERY_LENGTH || query.searchParams.size !== 1) return undefined;
  const projectId = query.searchParams.get('projectId');
  return isTeamCoordinatorId(projectId) ? projectId : undefined;
}

/** Optional owner review boundary; not mounted by the normal app. */
export function registerTeamCoordinatorApprovalPreviewRoutes(
  app: Hono,
  isVerifiedDashboardOwner: (context: Context) => boolean,
  configuration?: TeamCoordinatorApprovalPreviewRoutes,
): void {
  const config = configuration && Object.freeze({ ...configuration });
  const owner = config && Object.freeze({
    workspaceId: config.dashboardOwner.workspaceId, actorId: config.dashboardOwner.actorId,
  });

  app.get(PATH, (c) => {
    c.header('Cache-Control', 'no-store');
    if (!config || !owner) return c.json({ error: 'TEAM_APPROVAL_UNAVAILABLE' }, 503);
    if (!isVerifiedDashboardOwner(c)) return c.json({ error: 'OWNER_AUTH_REQUIRED' }, 401);

    const approvalId = c.req.param('id');
    const projectId = readProjectId(c.req.url);
    if (!isTeamCoordinatorId(approvalId) || projectId === undefined) {
      return c.json({ error: 'INVALID_TEAM_APPROVAL_QUERY' }, 400);
    }
    try {
      const now = config.now?.() ?? Date.now();
      if (!isEpochMillis(now)) throw new Error('Invalid approval clock');
      const project = Object.freeze({ ...owner, projectId });
      const scope = Object.freeze({ ...project, approvalId });
      const preview = config.store.readPendingPreview({ ...owner, role: 'owner' }, projectId, approvalId, now, (db) =>
        Object.is(config.canReadProject(project, db), true) ? config.resolveApproval(scope, db, now) : undefined);
      return preview ? c.json(preview) : c.json({ error: 'TEAM_APPROVAL_NOT_FOUND' }, 404);
    } catch {
      return c.json({ error: 'TEAM_APPROVAL_UNAVAILABLE' }, 503);
    }
  });
}
