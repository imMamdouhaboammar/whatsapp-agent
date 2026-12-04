import { isRecord, readChoice } from '../../domain/sqlite-values';

const taskStates = ['proposed', 'assigned', 'in_progress', 'submitted', 'completed', 'cancelled'] as const;
const taskHealth = ['on_track', 'at_risk', 'blocked', 'unknown'] as const;
const evidenceKinds = ['participant_claim', 'message', 'artifact', 'connector', 'reviewer_decision', 'owner_correction'] as const;
const verificationMethods = ['reviewer_evidence', 'self_attestation'] as const;
export const MAX_TASK_CRITERIA = 100;

export type TaskState = typeof taskStates[number];
export type TaskHealth = typeof taskHealth[number];
export type EvidenceKind = typeof evidenceKinds[number];

export interface TaskScope {
  workspaceId: string;
  projectId: string;
  objectiveId: string;
}

export interface Task extends TaskScope {
  id: string;
  assigneeId: string;
  title: string;
  dueAt: number | null;
  zone: string;
  state: TaskState;
  health: TaskHealth;
  revision: number;
  criteriaIds: string[];
}

export interface EvidenceRef {
  id: string;
  workspaceId: string;
  projectId: string;
  taskId: string;
  kind: EvidenceKind;
  sourceId: string;
  authorId: string;
  observedAt: number;
  recordedAt: number;
  excerptHash: string;
  supersedesId?: string;
}

export interface Criterion extends TaskScope {
  id: string;
  taskId: string;
  verification: typeof verificationMethods[number];
  reviewerId: string;
}

export function isTeamCoordinatorId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
}

export function isEpochMillis(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 8_640_000_000_000_000;
}

function readId(value: unknown, field: string): string {
  if (!isTeamCoordinatorId(value)) throw new TypeError(`Invalid ${field}`);
  return value;
}

function readEpoch(value: unknown, field: string): number {
  if (!isEpochMillis(value)) throw new TypeError(`Invalid ${field}`);
  return value;
}

function readText(value: unknown, field: string, limit: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > limit) throw new TypeError(`Invalid ${field}`);
  return value;
}

function readZone(value: unknown): string {
  const zone = readText(value, 'zone', 100);
  if (!/^[A-Za-z][A-Za-z0-9_+/-]*$/.test(zone)) throw new TypeError('Invalid zone');
  try {
    Intl.DateTimeFormat('en', { timeZone: zone });
  } catch {
    throw new TypeError('Invalid zone');
  }
  return zone;
}

function readCriteriaIds(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > MAX_TASK_CRITERIA) throw new TypeError('Invalid criteriaIds');
  const ids = Array.from(value, item => readId(item, 'criterion ID'));
  if (new Set(ids).size !== ids.length) throw new TypeError('Duplicate criterion IDs');
  return ids;
}

function readRevision(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new TypeError('Invalid revision');
  return value;
}

function readScope(record: Record<string, unknown>): TaskScope {
  return {
    workspaceId: readId(record.workspaceId, 'workspaceId'),
    projectId: readId(record.projectId, 'projectId'),
    objectiveId: readId(record.objectiveId, 'objectiveId'),
  };
}

export function parseTask(value: unknown): Task {
  if (!isRecord(value)) throw new TypeError('Invalid task');
  return {
    ...readScope(value),
    id: readId(value.id, 'task ID'),
    assigneeId: readId(value.assigneeId, 'assigneeId'),
    title: readText(value.title, 'title', 500),
    dueAt: value.dueAt === null ? null : readEpoch(value.dueAt, 'dueAt'),
    zone: readZone(value.zone),
    state: readChoice(value.state, taskStates, 'task state'),
    health: readChoice(value.health, taskHealth, 'task health'),
    revision: readRevision(value.revision),
    criteriaIds: readCriteriaIds(value.criteriaIds),
  };
}

export function parseEvidenceRef(value: unknown): EvidenceRef {
  if (!isRecord(value)) throw new TypeError('Invalid evidence');
  const id = readId(value.id, 'evidence ID');
  const observedAt = readEpoch(value.observedAt, 'observedAt');
  const recordedAt = readEpoch(value.recordedAt, 'recordedAt');
  if (recordedAt < observedAt) throw new TypeError('Evidence recorded before observation');
  const excerptHash = value.excerptHash;
  if (typeof excerptHash !== 'string' || !/^[0-9a-f]{64}$/.test(excerptHash)) throw new TypeError('Invalid excerptHash');
  const supersedesId = value.supersedesId === undefined ? undefined : readId(value.supersedesId, 'supersedesId');
  if (supersedesId === id) throw new TypeError('Evidence cannot supersede itself');
  return {
    id,
    workspaceId: readId(value.workspaceId, 'workspaceId'),
    projectId: readId(value.projectId, 'projectId'),
    taskId: readId(value.taskId, 'taskId'),
    kind: readChoice(value.kind, evidenceKinds, 'evidence kind'),
    sourceId: readText(value.sourceId, 'sourceId', 256),
    authorId: readId(value.authorId, 'authorId'),
    observedAt,
    recordedAt,
    excerptHash,
    ...(supersedesId === undefined ? {} : { supersedesId }),
  };
}

export function parseCriterion(value: unknown): Criterion {
  if (!isRecord(value)) throw new TypeError('Invalid criterion');
  return {
    ...readScope(value),
    id: readId(value.id, 'criterion ID'),
    taskId: readId(value.taskId, 'taskId'),
    reviewerId: readId(value.reviewerId, 'reviewerId'),
    verification: readChoice(value.verification, verificationMethods, 'verification method'),
  };
}
