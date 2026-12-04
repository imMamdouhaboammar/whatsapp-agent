import { expect, test } from 'bun:test';
import { ObjectiveDraftPlanner } from '../../src/agent/team-coordinator/planner';
import { projectDraftForReview, type TrustedDraftReviewContext } from '../../src/agent/team-coordinator/draft-review-projection';

async function fixture(deadline: number | null = 1_800_000_000_000, deadlineNotRequired = false) {
  const workspaceId = crypto.randomUUID();
  const principal = { role: 'owner', id: crypto.randomUUID(), workspaceId };
  const project = { workspaceId, id: crypto.randomUUID(), zone: 'Africa/Cairo' };
  const person = { id: crypto.randomUUID(), displayName: 'Synthetic directory name' };
  const credential = ['sk', 'live', 'a'.repeat(32)].join('_');
  const modelCredential = ['sk', 'a'.repeat(32)].join('-');
  const planner = new ObjectiveDraftPlanner({
    modelId: 'synthetic-model',
    model: { generateOnce: () => Promise.resolve({
      actualModelId: 'synthetic-model',
      text: JSON.stringify({
        objective: 'راجع العرض',
        tasks: [
          { key: 'quote', title: 'اقرأ العرض', assigneeId: person.id, criteria: ['حصر البنود'], deadline: 'objective' },
          { key: 'review', title: 'تحقق من البنود', assigneeId: null, criteria: [], deadline: 'none' },
        ],
        dependencies: [{ prerequisite: 'quote', dependent: 'review' }],
        questions: ['Follow up with the owner'],
      }),
    }) },
  });
  const result = await planner.proposeObjective({ principal, project, allowedPeople: [person] }, {
    projectId: project.id, brief: 'Private synthetic source brief', desiredDueAt: deadline, deadlineNotRequired,
  });
  if (result.status !== 'draft') throw new Error('Expected fake planner draft');
  const context: TrustedDraftReviewContext = {
    principal, project, allowedPersonIds: [person.id], desiredDueAt: deadline, deadlineNotRequired,
  };
  return { context, draft: result.draft, credential, modelCredential };
}

test('projects exact fake planner review fields, leaving review unconfirmed and minimizing metadata', async () => {
  const { draft, context } = await fixture();
  const projected = projectDraftForReview(context, draft);
  expect(projected).toEqual({
    state: draft.state, activation: draft.activation, narrativeAuthority: draft.narrativeAuthority,
    workspaceId: draft.workspaceId, projectId: draft.projectId, proposedBy: draft.proposedBy,
    zone: draft.zone, desiredDueAt: draft.desiredDueAt, objective: draft.objective,
    tasks: draft.tasks, dependencies: draft.dependencies,
    provenance: { skillVersion: draft.provenance.skillVersion, templateHash: draft.provenance.templateHash,
      outputHash: draft.provenance.outputHash },
  });
  expect(projected?.tasks[1]?.unresolved).toEqual(['assignee', 'due_date', 'criteria']);
  expect(projected?.tasks[0]?.unresolved).toEqual(['criteria']);
  expect(JSON.stringify(projected)).not.toMatch(/synthetic-model|Follow up|Private synthetic|directory name|elapsedMs|attempts/);
  if (!projected) throw new Error('Expected projection');
  draft.tasks[0]?.suggestedCriteria.push('Later edit');
  expect(projected.tasks[0]?.suggestedCriteria).toEqual(['حصر البنود']);
});

test('requires current trusted owner, project, allowed people, and normalized deadline facts', async () => {
  const { draft, context } = await fixture();
  for (const contextPatch of [
    { principal: { ...context.principal, role: 'member' } },
    { principal: { ...context.principal, id: crypto.randomUUID() } },
    { project: { ...context.project, workspaceId: crypto.randomUUID() } },
    { project: { ...context.project, id: crypto.randomUUID() } },
    { project: { ...context.project, zone: 'UTC' } },
    { allowedPersonIds: [] }, { desiredDueAt: null },
  ]) expect(projectDraftForReview({ ...context, ...contextPatch }, draft)).toBeUndefined();
  const noDeadline = await fixture(null, true);
  expect(projectDraftForReview(noDeadline.context, noDeadline.draft)?.tasks[1]?.deadlineSource).toBe('owner_no_deadline');
  expect(projectDraftForReview({ ...noDeadline.context, deadlineNotRequired: false }, noDeadline.draft)).toBeUndefined();
});

test('rejects extra fields, credentials, tampered status and invented structured conclusions', async () => {
  const { draft, context, credential, modelCredential } = await fixture();
  const [task, second] = draft.tasks;
  for (const candidate of [
    null, { ...draft, brief: 'private source' }, { ...draft, state: 'active' },
    { ...draft, activation: 'approved' }, { ...draft, narrativeAuthority: 'confirmed' }, { ...draft, objective: credential },
    { ...draft, objective: modelCredential }, { ...draft, objective: draft.objective + ' ' },
    { ...draft, provenance: { ...draft.provenance, toolCalls: ['synthetic'] } },
    { ...draft, provenance: { ...draft.provenance, modelId: credential } },
    { ...draft, provenance: { ...draft.provenance, outputHash: 'not-a-hash' } },
    { ...draft, tasks: [{ ...task, suggestedCriteria: [credential] }, second] },
    { ...draft, tasks: [{ ...task, dueAt: 123 }, second] },
    { ...draft, tasks: [{ ...task, unresolved: [] }, second] },
    { ...draft, tasks: [{ ...task, rawInput: 'private source' }, second] },
  ]) expect(projectDraftForReview(context, candidate)).toBeUndefined();
});

test('rejects unknown, repeated and cyclic edges and caps aggregate review bytes', async () => {
  const { draft, context } = await fixture();
  for (const edge of [{ prerequisite: 'review', dependent: 'quote' }, draft.dependencies[0],
    { prerequisite: 'quote', dependent: 'missing' }, { prerequisite: 'quote', dependent: 'quote' }]) {
    expect(projectDraftForReview(context, { ...draft, dependencies: [...draft.dependencies, edge] })).toBeUndefined();
  }
  const first = draft.tasks[0];
  const excessive = Array.from({ length: 10 }, (_, taskIndex) => ({
    ...first, key: 'draft' + taskIndex,
    suggestedCriteria: Array.from({ length: 10 }, (_item, criterionIndex) => 'ع'.repeat(380) + criterionIndex),
  }));
  expect(projectDraftForReview(context, { ...draft, tasks: excessive, dependencies: [] })).toBeUndefined();
});
