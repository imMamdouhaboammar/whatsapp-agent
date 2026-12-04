import {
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
  if (task.criteriaIds.length === 0 || !Array.isArray(checks) || task.criteriaIds.length !== checks.length) {
    throw new TaskTransitionError('insufficient_evidence');
  }
  const checked = new Map<string, CriterionVerification>();
  for (const check of checks) {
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
