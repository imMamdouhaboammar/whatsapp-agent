import { describe, expect, test } from 'bun:test';
import { MAX_TASK_CRITERIA, parseEvidenceRef, parseTask, type Criterion, type EvidenceRef, type Task } from '../../src/agent/team-coordinator/contracts';
import { parseTaskCommand, reduceTask, reduceTaskTransition, TaskTransitionError, type TaskCommand } from '../../src/agent/team-coordinator/reducer';

const id = () => crypto.randomUUID();
const workspaceId = id();
const projectId = id();
const objectiveId = id();
const taskId = id();
const assigneeId = id();
const reviewerId = id();
const criterionId = id();
const observedAt = 1_798_797_601_000;
const scope = { workspaceId, projectId, objectiveId };
const criterionScope = { ...scope, taskId };
const task: Task = {
  ...scope, id: taskId, assigneeId, title: 'Verify the synthetic report',
  zone: 'Africa/Cairo', dueAt: observedAt + 3_600_000, state: 'in_progress',
  health: 'blocked', revision: 4, criteriaIds: [criterionId],
};
const evidence: EvidenceRef = {
  workspaceId, projectId, taskId, id: id(), kind: 'artifact',
  sourceId: 'synthetic-report', authorId: assigneeId, observedAt,
  recordedAt: observedAt + 1000, excerptHash: 'a'.repeat(64),
};
const claim: EvidenceRef = { ...evidence, id: id(), kind: 'participant_claim' };
const criterion: Criterion = {
  ...criterionScope, id: criterionId, verification: 'reviewer_evidence', reviewerId,
};
const submitted: Task = { ...task, state: 'submitted', revision: 5 };
const approval = {
  kind: 'complete', expectedRevision: submitted.revision, reviewerId,
  checks: [{ criterion, evidence }],
} satisfies TaskCommand;

function transitionCode(run: () => unknown) {
  try {
    run();
    return undefined;
  } catch (error) {
    if (!(error instanceof TaskTransitionError)) throw error;
    return error.code;
  }
}

describe('team coordinator task contracts', () => {
  test('parses canonical scoped task records without aliasing their criteria', () => {
    const parsed = parseTask(task);
    expect(parsed).toEqual(task);
    expect(parsed.criteriaIds).not.toBe(task.criteriaIds);
    expect(parseTask({ ...task, dueAt: null, zone: 'UTC' }).dueAt).toBeNull();
  });

  test.each([
    { id: 'not-a-uuid' },
    { workspaceId: '' },
    { state: 'done' },
    { health: 'completed' },
    { zone: '+02:00' },
    { zone: 'Imaginary/Cairo' },
    { dueAt: 1.2 },
    { dueAt: 9e15 },
    { revision: -1 },
    { revision: 1.2 },
    { title: '  ' },
    { criteriaIds: [criterionId, criterionId] },
  ])('rejects malformed task fields: %j', patch => {
    expect(() => parseTask({ ...task, ...patch })).toThrow();
  });

  test('validates evidence kind, attribution, hash and source times', () => {
    expect(parseEvidenceRef(claim)).toEqual(claim);
    expect(() => parseEvidenceRef({ ...claim, kind: 'done' })).toThrow();
    expect(() => parseEvidenceRef({ ...claim, authorId: 'unknown' })).toThrow();
    expect(() => parseEvidenceRef({ ...claim, excerptHash: 'report raw contents' })).toThrow();
    expect(() => parseEvidenceRef({ ...claim, recordedAt: observedAt - 1 })).toThrow();
    expect(() => parseEvidenceRef({ ...claim, supersedesId: claim.id })).toThrow();
  });
});

describe('team coordinator task state', () => {
  test('assigns and starts only from the correct state', () => {
    const proposed: Task = { ...task, state: 'proposed', revision: 0 };
    const assigned = reduceTask(proposed, { kind: 'assign', expectedRevision: 0 });
    expect(assigned).toEqual({ ...proposed, state: 'assigned', revision: 1 });
    expect(reduceTask(assigned, { kind: 'start', expectedRevision: 1 })).toEqual({
      ...proposed, state: 'in_progress', revision: 2,
    });
    expect(transitionCode(() => reduceTask(proposed, { kind: 'start', expectedRevision: 0 }))).toBe('invalid_transition');
  });

  test('participant done is a submission, with health and deadline unchanged', () => {
    expect(reduceTask(task, { kind: 'submit', expectedRevision: 4, claim })).toEqual(submitted);
    expect(transitionCode(() => reduceTask(task, {
      kind: 'submit', expectedRevision: 4, claim: { ...claim, authorId: id() },
    }))).toBe('invalid_evidence');
  });

  test('parses dense review checks at the exact bound and rejects sparse or excessive checks', () => {
    const checks = Array.from({ length: MAX_TASK_CRITERIA }, () => ({
      criterion: { ...criterion, id: id() }, evidence,
    }));
    const dense = { ...approval, checks };
    const parsed = parseTaskCommand(dense);
    if (parsed.kind !== 'complete') throw new Error('Expected completion command');
    expect(parsed.checks.map(check => check.criterion.id)).toEqual(checks.map(check => check.criterion.id).toSorted());
    const applicable = { ...submitted, criteriaIds: checks.map(check => check.criterion.id) };
    expect(reduceTask(applicable, dense).state).toBe('completed');
    expect(() => parseTaskCommand({ ...dense, checks: [...checks, { criterion, evidence }] }))
      .toThrow('Invalid command checks');
    const sparse = approval.checks.slice();
    Reflect.deleteProperty(sparse, '0');
    const sparseReview = { ...approval, checks: sparse };
    expect(() => parseTaskCommand(sparseReview)).toThrow('Invalid command checks');
    expect(transitionCode(() => reduceTask(submitted, sparseReview))).toBe('insufficient_evidence');
  });

  test('completion requires an explicit configured reviewer and one valid check for every criterion', () => {
    expect(reduceTask(submitted, approval)).toEqual({ ...submitted, state: 'completed', revision: 6 });
    expect(transitionCode(() => reduceTask(submitted, { ...approval, reviewerId: id() }))).toBe('review_not_authorized');
    expect(transitionCode(() => reduceTask(submitted, { ...approval, checks: [] }))).toBe('insufficient_evidence');
    expect(transitionCode(() => reduceTask({ ...submitted, criteriaIds: [criterionId, id()] }, approval))).toBe('insufficient_evidence');
    expect(transitionCode(() => reduceTask(submitted, {
      ...approval, checks: [{ criterion, evidence: claim }],
    }))).toBe('invalid_evidence');
    expect(transitionCode(() => reduceTask(submitted, {
      ...approval, checks: [{ criterion, evidence: { ...evidence, projectId: id() } }],
    }))).toBe('invalid_evidence');
    expect(transitionCode(() => reduceTask(submitted, {
      ...approval, checks: [{ criterion: { ...criterion, objectiveId: id() }, evidence }],
    }))).toBe('invalid_evidence');
  });

  test('self-attestation is accepted as evidence only when the criterion explicitly allows it', () => {
    const selfCriterion = { ...criterion, verification: 'self_attestation' } as const;
    expect(reduceTask(submitted, { ...approval, checks: [{ criterion: selfCriterion, evidence: claim }] }).state).toBe('completed');
    expect(transitionCode(() => reduceTask(submitted, {
      ...approval, checks: [{ criterion: selfCriterion, evidence: { ...claim, authorId: id() } }],
    }))).toBe('invalid_evidence');
  });

  test('stale revisions and invalid commands leave the prior state unchanged', () => {
    expect(transitionCode(() => reduceTask(task, { kind: 'submit', expectedRevision: 3, claim }))).toBe('stale_revision');
    expect(transitionCode(() => {
      Reflect.apply(reduceTask, undefined, [task, { kind: 'complete_without_review', expectedRevision: 4 }]);
    })).toBe('invalid_transition');
    expect(task).toMatchObject({ state: 'in_progress', revision: 4 });
  });

  test('only a configured reviewer can reopen, and existing evidence is not mutated', () => {
    const completed = reduceTask(submitted, approval);
    const savedEvidence = { ...evidence };
    expect(transitionCode(() => reduceTask(completed, {
      kind: 'reopen', expectedRevision: 6, reviewerId: id(), criterion,
    }))).toBe('review_not_authorized');
    expect(reduceTask(completed, { kind: 'reopen', expectedRevision: 6, reviewerId, criterion })).toEqual({
      ...task, revision: 7,
    });
    expect(evidence).toEqual(savedEvidence);
    expect(completed.state).toBe('completed');
  });

  test('cancellation is explicit and terminal against later submissions', () => {
    const cancelled = reduceTask(task, { kind: 'cancel', expectedRevision: 4 });
    expect(cancelled).toEqual({ ...task, state: 'cancelled', revision: 5 });
    expect(transitionCode(() => reduceTask(cancelled, { kind: 'submit', expectedRevision: 5, claim }))).toBe('invalid_transition');
    expect(transitionCode(() => reduceTask(cancelled, { kind: 'cancel', expectedRevision: 5 }))).toBe('invalid_transition');
  });
});

describe('team coordinator transition audit projection', () => {
  test('records the source evidence ID for a participant submission', () => {
    expect(reduceTaskTransition(task, { kind: 'submit', expectedRevision: 4, claim })).toEqual({
      task: submitted,
      event: { kind: 'task.submitted', claimEvidenceId: claim.id },
    });
  });

  test('records the actual verification basis for each criterion without raw content', () => {
    const attestedCriterion: Criterion = { ...criterion, id: id(), verification: 'self_attestation' };
    const twoCriteriaTask = { ...submitted, criteriaIds: [criterion.id, attestedCriterion.id] };
    const completion = reduceTaskTransition(twoCriteriaTask, {
      ...approval,
      checks: [{ criterion: attestedCriterion, evidence: claim }, { criterion, evidence }],
    });
    expect(completion).toEqual({
      task: { ...twoCriteriaTask, state: 'completed', revision: 6 },
      event: {
        kind: 'task.completed',
        reviewerId,
        checks: [
          { criterionId: criterion.id, evidenceId: evidence.id, verification: 'reviewed_evidence' },
          { criterionId: attestedCriterion.id, evidenceId: claim.id, verification: 'self_attestation' },
        ],
      },
    });
    expect(reduceTaskTransition(submitted, {
      ...approval, checks: [{ criterion: { ...criterion, verification: 'self_attestation' }, evidence }],
    }).event).toEqual({
      kind: 'task.completed', reviewerId,
      checks: [{ criterionId: criterion.id, evidenceId: evidence.id, verification: 'reviewed_evidence' }],
    });

    const reopened = reduceTaskTransition(completion.task, {
      kind: 'reopen', expectedRevision: 6, reviewerId, criterion,
    });
    expect(reopened.event).toEqual({ kind: 'task.reopened', reviewerId, criterionId: criterion.id });
    expect(reopened.task.state).toBe('in_progress');
    expect(completion.event).toMatchObject({ kind: 'task.completed', reviewerId });
  });

  test('caps the number of criteria before building a single review projection', () => {
    expect(() => parseTask({ ...task, criteriaIds: Array.from({ length: 101 }, id) })).toThrow('Invalid criteriaIds');
  });
});
