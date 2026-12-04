import type { Database } from 'bun:sqlite';
import type { Context, Hono } from 'hono';
import { isTeamCoordinatorId } from '../agent/team-coordinator/contracts';
import { isRecord } from '../domain/sqlite-values';

export type TeamCoordinatorMutationConfig = Readonly<{
  database: Database;
  dashboardOwner: Readonly<{ workspaceId: string; actorId: string }>;
  now?: () => number;
  onEnrollMember: (input: {
    workspaceId: string;
    actorId: string;
    projectId: string;
    memberId: string;
    mutationId: string;
    displayName: string;
    zone: string;
  }) => unknown;
  onRevokeMember: (input: {
    workspaceId: string;
    actorId: string;
    projectId: string;
    memberId: string;
    mutationId: string;
    reason: string;
  }) => unknown;
  onObjectiveLifecycle: (input: {
    workspaceId: string;
    actorId: string;
    projectId: string;
    objectiveId: string;
    mutationId: string;
    expectedRevision: number;
    action: 'activate' | 'pause' | 'resume' | 'cancel';
  }) => unknown;
  onEmergencyStop: (input: {
    workspaceId: string;
    actorId: string;
    mutationId: string;
    scope: 'workspace' | 'project' | 'task';
    targetId?: string;
  }) => unknown;
}>;

const PREFIX = '/api/team-coordinator/v1';
const MAX_BODY_BYTES = 2048;

async function readJsonObject(request: Request): Promise<Record<string, unknown> | undefined> {
  if (!/^application\/json(?:\s*;|\s*$)/i.test(request.headers.get('content-type') ?? '') || !request.body) {
    return undefined;
  }
  const text = await request.text();
  if (Buffer.byteLength(text, 'utf8') > MAX_BODY_BYTES) return undefined;
  try {
    const parsed: unknown = JSON.parse(text);
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function hasExactKeys(obj: Record<string, unknown>, allowed: readonly string[], required: readonly string[]): boolean {
  const keys = Object.keys(obj);
  const allowedSet = new Set(allowed);
  return keys.every(k => allowedSet.has(k)) && required.every(k => keys.includes(k));
}

function nonEmptyBoundedString(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= max;
}

export function registerTeamCoordinatorMutationRoutes(
  app: Hono,
  isVerifiedOwner: (c: Context) => boolean | Promise<boolean>,
  config?: TeamCoordinatorMutationConfig,
): void {
  const guard = async (c: Context): Promise<Response | undefined> => {
    if (!await isVerifiedOwner(c)) {
      return c.json({ error: 'unauthorized', code: 'UNAUTHORIZED' }, 401);
    }
    if (!config) {
      return c.json({ error: 'disabled', code: 'FEATURE_DISABLED' }, 503);
    }
    return undefined;
  };

  app.post(`${PREFIX}/members/enroll`, async (c) => {
    const denied = await guard(c);
    if (denied || !config) return denied;
    const body = await readJsonObject(c.req.raw);
    if (!body || !hasExactKeys(body, ['projectId', 'memberId', 'mutationId', 'displayName', 'zone'], ['projectId', 'memberId', 'mutationId', 'displayName', 'zone'])
      || !isTeamCoordinatorId(body.projectId) || !isTeamCoordinatorId(body.memberId) || !isTeamCoordinatorId(body.mutationId)
      || !nonEmptyBoundedString(body.displayName, 120) || !nonEmptyBoundedString(body.zone, 100)) {
      return c.json({ error: 'invalid_request', code: 'INVALID_REQUEST' }, 400);
    }
    return c.json(config.onEnrollMember({
      workspaceId: config.dashboardOwner.workspaceId,
      actorId: config.dashboardOwner.actorId,
      projectId: body.projectId,
      memberId: body.memberId,
      mutationId: body.mutationId,
      displayName: body.displayName.trim(),
      zone: body.zone.trim(),
    }), 200);
  });

  app.post(`${PREFIX}/members/:id/revoke`, async (c) => {
    const denied = await guard(c);
    if (denied || !config) return denied;
    const memberId = c.req.param('id');
    const body = await readJsonObject(c.req.raw);
    if (!isTeamCoordinatorId(memberId) || !body
      || !hasExactKeys(body, ['projectId', 'mutationId', 'reason'], ['projectId', 'mutationId', 'reason'])
      || !isTeamCoordinatorId(body.projectId) || !isTeamCoordinatorId(body.mutationId)
      || !nonEmptyBoundedString(body.reason, 120)) {
      return c.json({ error: 'invalid_request', code: 'INVALID_REQUEST' }, 400);
    }
    return c.json(config.onRevokeMember({
      workspaceId: config.dashboardOwner.workspaceId,
      actorId: config.dashboardOwner.actorId,
      projectId: body.projectId,
      memberId,
      mutationId: body.mutationId,
      reason: body.reason.trim(),
    }), 200);
  });

  for (const action of ['activate', 'pause', 'resume', 'cancel'] as const) {
    app.post(`${PREFIX}/objectives/:id/${action}`, async (c) => {
      const denied = await guard(c);
      if (denied || !config) return denied;
      const objectiveId = c.req.param('id');
      const body = await readJsonObject(c.req.raw);
      if (!isTeamCoordinatorId(objectiveId) || !body
        || !hasExactKeys(body, ['projectId', 'mutationId', 'expectedRevision'], ['projectId', 'mutationId', 'expectedRevision'])
        || !isTeamCoordinatorId(body.projectId) || !isTeamCoordinatorId(body.mutationId)
        || typeof body.expectedRevision !== 'number' || !Number.isSafeInteger(body.expectedRevision) || body.expectedRevision < 0) {
        return c.json({ error: 'invalid_request', code: 'INVALID_REQUEST' }, 400);
      }
      return c.json(config.onObjectiveLifecycle({
        workspaceId: config.dashboardOwner.workspaceId,
        actorId: config.dashboardOwner.actorId,
        projectId: body.projectId,
        objectiveId,
        mutationId: body.mutationId,
        expectedRevision: body.expectedRevision,
        action,
      }), 200);
    });
  }

  app.post(`${PREFIX}/emergency-stop`, async (c) => {
    const denied = await guard(c);
    if (denied || !config) return denied;
    const body = await readJsonObject(c.req.raw);
    if (!body || !hasExactKeys(body, ['mutationId', 'scope', 'targetId'], ['mutationId', 'scope'])
      || !isTeamCoordinatorId(body.mutationId)
      || (body.scope !== 'workspace' && body.scope !== 'project' && body.scope !== 'task')
      || (body.targetId !== undefined && !isTeamCoordinatorId(body.targetId))) {
      return c.json({ error: 'invalid_request', code: 'INVALID_REQUEST' }, 400);
    }
    return c.json(config.onEmergencyStop({
      workspaceId: config.dashboardOwner.workspaceId,
      actorId: config.dashboardOwner.actorId,
      mutationId: body.mutationId,
      scope: body.scope,
      targetId: typeof body.targetId === 'string' ? body.targetId : undefined,
    }), 200);
  });
}
