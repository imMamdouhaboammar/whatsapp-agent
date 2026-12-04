import type { Context, Hono } from 'hono';
import type { ExecutiveRoomBindingStore } from '../agent/team-coordinator/executive/room-binding';
import type { MemoryCurator } from '../agent/team-coordinator/learning/curator';
import type { ExecutiveMemoryRepository } from '../agent/team-coordinator/learning/repository';
import { isRecord } from '../domain/sqlite-values';

export interface TeamCoordinatorExecutiveRoutesConfig {
  workspaceId: string;
  roomStore: ExecutiveRoomBindingStore;
  memoryRepo: ExecutiveMemoryRepository;
  curator: MemoryCurator;
}

const PREFIX = '/api/team-coordinator/v1/executive';

export function registerTeamCoordinatorExecutiveRoutes(
  app: Hono,
  isVerifiedOwner: (c: Context) => boolean | Promise<boolean>,
  config?: TeamCoordinatorExecutiveRoutesConfig,
): void {
  const guard = async (c: Context): Promise<Response | undefined> => {
    if (!await isVerifiedOwner(c)) return c.json({ error: 'unauthorized' }, 401);
    if (!config) return c.json({ error: 'disabled' }, 503);
    return undefined;
  };

  app.get(`${PREFIX}/room`, async (c) => {
    const denied = await guard(c);
    if (denied || !config) return denied;
    const roomId = c.req.query('roomId');
    if (!roomId) return c.json({ error: 'invalid_room_id' }, 400);
    const binding = config.roomStore.getBinding(config.workspaceId, roomId);
    if (!binding) return c.json({ error: 'not_found' }, 404);
    return c.json(binding, 200);
  });

  app.get(`${PREFIX}/memories`, async (c) => {
    const denied = await guard(c);
    if (denied || !config) return denied;
    const projectId = c.req.query('projectId');
    if (!projectId) return c.json({ error: 'invalid_project_id' }, 400);
    const memories = config.memoryRepo.listActive({ workspaceId: config.workspaceId, projectId });
    return c.json({ memories }, 200);
  });

  app.post(`${PREFIX}/memories/:id/revoke`, async (c) => {
    const denied = await guard(c);
    if (denied || !config) return denied;
    const memoryId = c.req.param('id');
    const body: unknown = await c.req.json().catch(() => undefined);
    if (!isRecord(body) || typeof body.expectedRevision !== 'number' || typeof body.actorId !== 'string') {
      return c.json({ error: 'invalid_request' }, 400);
    }
    config.curator.forgetMemory({
      workspaceId: config.workspaceId,
      memoryId,
      expectedRevision: body.expectedRevision,
      actorId: body.actorId,
    });
    return c.json({ ok: true, memoryId }, 200);
  });
}
