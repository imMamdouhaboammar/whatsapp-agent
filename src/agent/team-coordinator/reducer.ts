import { isRecord } from '../../domain/sqlite-values';
import {
  isTeamCoordinatorId,
  MAX_TASK_CRITERIA,
  parseCriterion,
  parseEvidenceRef,
  parseTask,
  type Criterion,
  type EvidenceRef,
  type Task,
  type TaskState,
} from './contracts';

interface CriterionCheck {
  criterion: Criterion;
  evidence: EvidenceRef;
}

export type TaskCommand = { expectedRevision: number } & (
  | { kind: 'assign' | 'start' | 'cancel' }
  | { kind: 'submit'; claim: EvidenceRef }
  | { kind: 'complete'; reviewerId: string; checks: CriterionCheck[] }
  | { kind: 'reopen'; reviewerId: string; criterion: Criterion }
);

const commandFields = ['kind', 'expectedRevision'];
const criterionFields = ['id', 'workspaceId', 'projectId', 'objectiveId', 'taskId', 'verification', 'reviewerId'];
const evidenceFields = ['id', 'workspaceId', 'projectId', 'taskId', 'kind', 'sourceId', 'authorId',
  'observedAt', 'recordedAt', 'excerptHash', 'supersedesId'];

function requireClosedRecord(value: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (!isRecord(value)) throw new TypeError('Invalid command record');
  for (const key in value) {
    if (!allowed.includes(key)) throw new TypeError('Unknown command field');
  }
  return value;
}

function commandReviewer(value: unknown): string {
  if (!isTeamCoordinatorId(value)) throw new TypeError('Invalid command reviewer');
  return value;
}

function parseCommandChecks(value: unknown): CriterionCheck[] {
  if (!Array.isArray(value)) throw new TypeError('Invalid command checks');
  const count = value.length;
  if (count === 0 || count > MAX_TASK_CRITERIA) throw new TypeError('Invalid command checks');
  const checks: CriterionCheck[] = [];
  for (let index = 0; index < count; index++) {
    if (!Object.hasOwn(value, index)) throw new TypeError('Invalid command checks');
    const check = requireClosedRecord(value[index], ['criterion', 'evidence']);
    checks.push({
      criterion: parseCriterion(requireClosedRecord(check.criterion, criterionFields)),
      evidence: parseEvidenceRef(requireClosedRecord(check.evidence, evidenceFields)),
    });
  }
  if (new Set(checks.map(check => check.criterion.id)).size !== checks.length) {
    throw new TypeError('Duplicate command criterion checks');
  }
  return checks.toSorted((a, b) => a.criterion.id < b.criterion.id ? -1 : a.criterion.id > b.criterion.id ? 1 : 0);
}

export function parseTaskCommand(value: unknown): TaskCommand {
  if (!isRecord(value)) throw new TypeError('Invalid command');
  const { kind, expectedRevision } = value;
  if (typeof expectedRevision !== 'number' || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
    throw new TypeError('Invalid command revision');
  }
  switch (kind) {
    case 'assign':
    case 'start':
    case 'cancel':
      requireClosedRecord(value, commandFields);
      return { kind, expectedRevision };
    case 'submit':
      requireClosedRecord(value, [...commandFields, 'claim']);
      return { kind, expectedRevision, claim: parseEvidenceRef(requireClosedRecord(value.claim, evidenceFields)) };
    case 'complete':
      requireClosedRecord(value, [...commandFields, 'reviewerId', 'checks']);
      return { kind, expectedRevision, reviewerId: commandReviewer(value.reviewerId), checks: parseCommandChecks(value.checks) };
    case 'reopen':
      requireClosedRecord(value, [...commandFields, 'reviewerId', 'criterion']);
      return { kind, expectedRevision, reviewerId: commandReviewer(value.reviewerId),
        criterion: parseCriterion(requireClosedRecord(value.criterion, criterionFields)) };
    default:
      throw new TypeError('Invalid command kind');
  }
}

interface CriterionVerification {
  readonly criterionId: string;
  readonly evidenceId: string;
  readonly verification: 'self_attestation' | 'reviewed_evidence';
}

export type TaskTransitionEvent =
  | { kind: 'task.assigned' | 'task.started' | 'task.cancelled' }
  | { kind: 'task.submitted'; claimEvidenceId: string }
  | { kind: 'task.completed'; reviewerId: string; checks: readonly CriterionVerification[] }
  | { kind: 'task.reopened'; reviewerId: string; criterionId: string };

export interface TaskTransition {
  task: Task;
  event: TaskTransitionEvent;
}

type TaskTransitionCode =
  | 'stale_revision'
  | 'revision_exhausted'
  | 'invalid_transition'
  | 'invalid_evidence'
  | 'insufficient_evidence'
  | 'review_not_authorized';

export class TaskTransitionError extends Error {
  constructor(readonly code: TaskTransitionCode) {
    super(code);
    this.name = 'TaskTransitionError';
  }
}

function sameTask(task: Task, ref: Pick<EvidenceRef, 'workspaceId' | 'projectId' | 'taskId'>): boolean {
  return ref.workspaceId === task.workspaceId && ref.projectId === task.projectId && ref.taskId === task.id;
}

function requireState(task: Task, state: TaskState): void {
  if (task.state !== state) throw new TaskTransitionError('invalid_transition');
}

function reviewedCriterion(task: Task, input: Criterion, reviewerId: string): Criterion {
  const criterion = parseCriterion(input);
  if (!sameTask(task, criterion) || criterion.objectiveId !== task.objectiveId || !task.criteriaIds.includes(criterion.id)) {
    throw new TaskTransitionError('invalid_evidence');
  }
  if (criterion.reviewerId !== reviewerId) throw new TaskTransitionError('review_not_authorized');
  return criterion;
}

function completionChecks(task: Task, reviewerId: string, checks: CriterionCheck[]): CriterionVerification[] {
  const count = Array.isArray(checks) ? checks.length : 0;
  if (count === 0 || count > MAX_TASK_CRITERIA || task.criteriaIds.length !== count) {
    throw new TaskTransitionError('insufficient_evidence');
  }
  const checked = new Map<string, CriterionVerification>();
  for (let index = 0; index < count; index++) {
    const check = Object.hasOwn(checks, index) ? checks[index] : undefined;
    if (!check) throw new TaskTransitionError('insufficient_evidence');
    const criterion = reviewedCriterion(task, check.criterion, reviewerId);
    if (checked.has(criterion.id)) throw new TaskTransitionError('insufficient_evidence');

    const evidence = parseEvidenceRef(check.evidence);
    if (!sameTask(task, evidence)) throw new TaskTransitionError('invalid_evidence');
    const selfAttested = evidence.kind === 'participant_claim';
    if (selfAttested && (criterion.verification !== 'self_attestation' || evidence.authorId !== task.assigneeId)) {
      throw new TaskTransitionError('invalid_evidence');
    }
    checked.set(criterion.id, {
      criterionId: criterion.id,
      evidenceId: evidence.id,
      verification: selfAttested ? 'self_attestation' : 'reviewed_evidence',
    });
  }
  return task.criteriaIds.map(criterionId => {
    const check = checked.get(criterionId);
    if (!check) throw new TaskTransitionError('insufficient_evidence');
    return check;
  });
}

function transitionOutcome(task: Task, command: TaskCommand): { state: TaskState; event: TaskTransitionEvent } {
  switch (command.kind) {
    case 'assign':
      requireState(task, 'proposed');
      return { state: 'assigned', event: { kind: 'task.assigned' } };
    case 'start':
      requireState(task, 'assigned');
      return { state: 'in_progress', event: { kind: 'task.started' } };
    case 'submit': {
      requireState(task, 'in_progress');
      const claim = parseEvidenceRef(command.claim);
      if (!sameTask(task, claim) || claim.kind !== 'participant_claim' || claim.authorId !== task.assigneeId) {
        throw new TaskTransitionError('invalid_evidence');
      }
      return { state: 'submitted', event: { kind: 'task.submitted', claimEvidenceId: claim.id } };
    }
    case 'complete':
      requireState(task, 'submitted');
      return { state: 'completed', event: {
        kind: 'task.completed', reviewerId: command.reviewerId,
        checks: completionChecks(task, command.reviewerId, command.checks),
      } };
    case 'reopen': {
      requireState(task, 'completed');
      const criterion = reviewedCriterion(task, command.criterion, command.reviewerId);
      return { state: 'in_progress', event: {
        kind: 'task.reopened', reviewerId: command.reviewerId, criterionId: criterion.id,
      } };
    }
    case 'cancel':
      if (task.state === 'completed' || task.state === 'cancelled') throw new TaskTransitionError('invalid_transition');
      return { state: 'cancelled', event: { kind: 'task.cancelled' } };
    default:
      throw new TaskTransitionError('invalid_transition');
  }
}

/**
 * Resolve actor identity and load persisted criteria/evidence at the trusted caller.
 * A completion is one configured reviewer's decision; TC10 handles composing separate approvals.
 * Append the event atomically with the task mutation; reopening must not replace prior review evidence.
 */
export function reduceTaskTransition(input: Task, command: TaskCommand): TaskTransition {
  const task = parseTask(input);
  if (command.expectedRevision !== task.revision) throw new TaskTransitionError('stale_revision');
  if (task.revision === Number.MAX_SAFE_INTEGER) throw new TaskTransitionError('revision_exhausted');
  const { state, event } = transitionOutcome(task, command);
  return { task: { ...task, state, revision: task.revision + 1 }, event };
}

export function reduceTask(input: Task, command: TaskCommand): Task {
  return reduceTaskTransition(input, command).task;
}
