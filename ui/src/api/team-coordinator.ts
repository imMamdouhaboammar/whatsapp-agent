import { ApiError } from './client';
import { boolean, fields, record, type ResponseContract } from './response-contracts';

const BASE = '/api/team-coordinator/v1';
const LIMIT = 20;

type Fields = Parameters<typeof fields>[0];
function exact<T extends Fields>(properties: T) {
  const shape = fields(properties);
  return (value: unknown): value is typeof shape extends ResponseContract<infer ShapeValue> ? ShapeValue : never =>
    shape(value) && record(value) && Object.keys(value).length === Object.keys(properties).length;
}

function oneOf<const T extends readonly (string | boolean)[]>(...choices: T): ResponseContract<T[number]> {
  return (value): value is T[number] => choices.some(choice => choice === value);
}

function nullable<T>(matches: ResponseContract<T>): ResponseContract<T | null> {
  return (value): value is T | null => value === null || matches(value);
}

function boundedArray<T>(matches: ResponseContract<T>, limit: number): ResponseContract<T[]> {
  return (value): value is T[] => Array.isArray(value) && value.length <= limit && value.every(matches);
}

const uuid: ResponseContract<string> = (value): value is string =>
  typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
const integer: ResponseContract<number> = (value): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const epoch: ResponseContract<number> = (value): value is number => integer(value) && value <= 8_640_000_000_000_000;
const zone: ResponseContract<string> = (value): value is string =>
  typeof value === 'string' && value.length >= 1 && value.length <= 100;

const taskFields = {
  taskId: uuid, objectiveId: uuid, state: oneOf('proposed', 'assigned', 'in_progress', 'submitted', 'completed', 'cancelled'),
  health: oneOf('on_track', 'at_risk', 'blocked', 'unknown'), dueAt: nullable(epoch), overdue: boolean,
};
const detailedFields = { ...taskFields, revision: integer, zone, criterionCount: integer };
const evidenceFields = {
  substantiation: oneOf('reviewed_complete', 'self_attested_complete', 'participant_claim', 'not_submitted', 'unknown'),
  evidence: boundedArray(exact({
    evidenceId: uuid, observedAt: epoch,
    kind: oneOf('participant_claim', 'message', 'artifact', 'connector', 'reviewer_decision', 'owner_correction'),
  }), 100),
  source: exact({ taskEventAt: nullable(epoch), observedAt: nullable(epoch), ageMs: nullable(integer) }),
};
const scope = { projectId: uuid, cutoffAt: epoch };
const taskCursor = exact({ objectiveId: uuid, taskId: uuid });
const revisionCursor = exact({ revision: integer });
const sourceAvailability = oneOf('available', 'unavailable');

function adjacent<T>(entry: ResponseContract<T>) {
  return nullable(exact({ items: boundedArray(entry, 5), hasMore: boolean }));
}

const digestResponse = exact({
  ...scope, workspaceId: uuid, sources: exact({ dependencies: sourceAvailability, approvals: sourceAvailability }),
  tasks: boundedArray(exact({
    ...taskFields, ...evidenceFields,
    blocker: nullable(oneOf('dependency_pending', 'reported_reason_unknown')),
    dependencies: adjacent(exact({ dependencyId: uuid, state: oneOf('requested', 'available', 'received', 'verified') })),
    decisions: adjacent(exact({ approvalId: uuid, proposedAt: epoch, expiresAt: epoch, eligibility: oneOf('unknown') })),
  }), LIMIT),
  nextCursor: nullable(taskCursor),
  counts: exact({ basis: oneOf('page'), onPage: integer, reviewedComplete: integer, selfAttestedComplete: integer,
    participantClaims: integer, unknown: integer, overdueOpen: integer }),
});
const taskListResponse = exact({ ...scope, tasks: boundedArray(exact(detailedFields), LIMIT), nextCursor: nullable(taskCursor) });
const taskDetailResponse = exact({ ...scope, ...detailedFields, ...evidenceFields });
const timelineResponse = exact({
  ...scope, taskId: uuid, revision: integer, blockedByCutoff: boolean, nextCursor: nullable(revisionCursor),
  events: boundedArray(exact({
    eventId: uuid, revision: integer, occurredAt: epoch,
    kind: oneOf('task.created', 'task.assigned', 'task.started', 'task.submitted', 'task.completed', 'task.reopened', 'task.cancelled'),
  }), LIMIT),
});
const objectiveResponse = exact({ objectives: boundedArray(exact({ id: uuid }), LIMIT), nextCursor: nullable(uuid) });
const projectResponse = exact({ projects: boundedArray(exact({ id: uuid }), LIMIT), nextCursor: nullable(uuid) });
const contextResponse = exact({ workspaceId: uuid, sessionEpoch: integer });
const capabilitiesResponse = exact({ objectives: oneOf(true), liveEffects: oneOf(false) });

type Output<T> = T extends ResponseContract<infer Value> ? Value : never;
export type TeamCoordinatorDigest = Output<typeof digestResponse>;
export type TeamCoordinatorTaskList = Output<typeof taskListResponse>;
export type TeamCoordinatorTaskDetail = Output<typeof taskDetailResponse>;
export type TeamCoordinatorTimeline = Output<typeof timelineResponse>;
export type TeamCoordinatorProjects = Output<typeof projectResponse>;
export type TeamCoordinatorObjectives = Output<typeof objectiveResponse>;
export type TeamCoordinatorBrowserContext = Output<typeof contextResponse>;
export type TeamCoordinatorMetadataCapabilities = Output<typeof capabilitiesResponse>;
export type TeamCoordinatorTaskCursor = Output<typeof taskCursor>;
export type TeamCoordinatorRevisionCursor = Output<typeof revisionCursor>;

interface ReadOptions { signal?: AbortSignal }
interface PageOptions<Cursor> extends ReadOptions { limit?: number; after?: Cursor }
type ReadFetch = (url: string, init: RequestInit) => Promise<Response>;

function invalidRequest(): never {
  throw new ApiError('Invalid team coordinator read request', 400);
}

function projectQuery(projectId: string, limit?: number) {
  if (!uuid(projectId) || (limit !== undefined && (!integer(limit) || limit < 1 || limit > LIMIT))) return invalidRequest();
  const query = new URLSearchParams({ projectId });
  if (limit !== undefined) query.set('limit', String(limit));
  return query;
}

function taskPageQuery(projectId: string, options?: PageOptions<TeamCoordinatorTaskCursor>) {
  const query = projectQuery(projectId, options?.limit);
  if (options?.after !== undefined) {
    if (!taskCursor(options.after)) invalidRequest();
    query.set('afterObjectiveId', options.after.objectiveId);
    query.set('afterTaskId', options.after.taskId);
  }
  return query;
}

function taskPath(taskId: string): string {
  if (!uuid(taskId)) return invalidRequest();
  return '/tasks/' + taskId;
}

export function createTeamCoordinatorReadClient(readFetch: ReadFetch = (url, init) => fetch(url, init)) {
  async function get<T>(
    path: string, query: URLSearchParams, matches: ResponseContract<T>, signal?: AbortSignal, relevant?: (value: T) => boolean,
  ): Promise<T> {
    signal?.throwIfAborted();
    const search = query.toString();
    const res = await readFetch(`${BASE}${path}${search ? '?' + search : ''}`, {
      method: 'GET', cache: 'no-store', credentials: 'same-origin', redirect: 'error', signal,
    });
    signal?.throwIfAborted();
    // HTTP status is useful to callers. Do not surface arbitrary server-provided error bodies.
    if (!res.ok) throw new ApiError('Team coordinator read failed', res.status);
    const invalid = () => new ApiError('Invalid team coordinator read response', res.status);
    if (!/^application\/json(?:\s*;|\s*$)/i.test(res.headers.get('content-type') ?? '')) throw invalid();
    let value: unknown;
    try {
      value = await res.json();
    } catch (error: unknown) {
      signal?.throwIfAborted();
      if (error instanceof Error && error.name === 'AbortError') throw error;
      throw invalid();
    }
    signal?.throwIfAborted();
    if (!matches(value) || (relevant && !relevant(value))) throw invalid();
    return value;
  }

  return {
    async getContext(options?: ReadOptions) {
      return get('/context', new URLSearchParams(), contextResponse, options?.signal);
    },
    async listProjects(options?: PageOptions<string>) {
      const query = new URLSearchParams();
      const { limit, after } = options ?? {};
      if (limit !== undefined) {
        if (!integer(limit) || limit < 1 || limit > LIMIT) invalidRequest();
        query.set('limit', String(limit));
      }
      if (after !== undefined) {
        if (!uuid(after)) invalidRequest();
        query.set('afterProjectId', after);
      }
      return get('/projects', query, projectResponse, options?.signal, page => {
        let previous = after ?? '';
        for (const project of page.projects) {
          if (project.id <= previous) return false;
          previous = project.id;
        }
        return page.projects.length <= (limit ?? LIMIT)
          && (page.nextCursor === null || page.nextCursor === page.projects.at(-1)?.id);
      });
    },
    async digest(projectId: string, options?: PageOptions<TeamCoordinatorTaskCursor>) {
      return get('/digest', taskPageQuery(projectId, options), digestResponse, options?.signal, value => value.projectId === projectId);
    },
    async listTasks(projectId: string, options?: PageOptions<TeamCoordinatorTaskCursor>) {
      return get('/tasks', taskPageQuery(projectId, options), taskListResponse, options?.signal, value => value.projectId === projectId);
    },
    async getTask(projectId: string, taskId: string, options?: ReadOptions) {
      return get(taskPath(taskId), projectQuery(projectId), taskDetailResponse, options?.signal,
        value => value.projectId === projectId && value.taskId === taskId);
    },
    async getTimeline(projectId: string, taskId: string, options?: PageOptions<TeamCoordinatorRevisionCursor>) {
      const query = projectQuery(projectId, options?.limit);
      if (options?.after !== undefined) {
        if (!revisionCursor(options.after)) invalidRequest();
        query.set('afterRevision', String(options.after.revision));
      }
      return get(taskPath(taskId) + '/timeline', query, timelineResponse, options?.signal,
        value => value.projectId === projectId && value.taskId === taskId);
    },
    async listObjectives(projectId: string, options?: PageOptions<string>) {
      const query = projectQuery(projectId, options?.limit);
      if (options?.after !== undefined) {
        if (!uuid(options.after)) invalidRequest();
        query.set('afterObjectiveId', options.after);
      }
      return get('/objectives', query, objectiveResponse, options?.signal);
    },
    async getCapabilities(projectId: string, options?: ReadOptions) {
      return get('/capabilities', projectQuery(projectId), capabilitiesResponse, options?.signal);
    },
  };
}

export const teamCoordinatorReadApi = createTeamCoordinatorReadClient();
