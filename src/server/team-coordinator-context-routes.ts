import type { Hono } from 'hono';
import { isTeamCoordinatorId } from '../agent/team-coordinator/contracts';
import type { DashboardAuth } from './dashboard-auth';

export interface TeamCoordinatorContextRoutes {
  /** Host mapping of the owner already authenticated by this dashboard. */
  readonly isReady?: () => boolean;
  readonly dashboardOwner: Readonly<{ actorId: string; workspaceId: string }>;
}

/** Optional browser context for read-only composition; the payload is never an authority token. */
export function registerTeamCoordinatorContextRoutes(
  app: Hono, dashboardAuth: DashboardAuth, config?: TeamCoordinatorContextRoutes,
): void {
  const workspaceId = config?.dashboardOwner.workspaceId;
  const ownerId = config?.dashboardOwner.actorId;
  app.get('/api/team-coordinator/v1/context', (c) => {
    c.header('Cache-Control', 'no-store');
    if (!isTeamCoordinatorId(workspaceId) || !isTeamCoordinatorId(ownerId)) {
      return c.json({ error: 'TEAM_CONTEXT_UNAVAILABLE' }, 503);
    }
    const sessionEpoch = dashboardAuth.browserSessionEpoch(c);
    if (sessionEpoch === undefined) return c.json({ error: 'Owner authentication required' }, 401);
    try {
      if (config?.isReady && !config.isReady()) return c.json({ error: 'TEAM_CONTEXT_UNAVAILABLE' }, 503);
    } catch { return c.json({ error: 'TEAM_CONTEXT_UNAVAILABLE' }, 503); }
    if (new URL(c.req.url).search) return c.json({ error: 'INVALID_TEAM_CONTEXT_QUERY' }, 400);
    return c.json({ workspaceId, sessionEpoch });
  });
}
