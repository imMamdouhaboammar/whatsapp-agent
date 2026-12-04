import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { ObjectiveDraftInputError, ObjectiveDraftPlanner, type DraftModelRequest } from '../../src/agent/team-coordinator/planner';

const workspaceId = crypto.randomUUID();
const projectId = crypto.randomUUID();
const memberId = crypto.randomUUID();
const ownerId = crypto.randomUUID();
const anotherMemberId = crypto.randomUUID();
const dueAt = 1_798_797_601_000;

const context = {
  principal: { role: 'owner', id: ownerId, workspaceId },
  project: { id: projectId, workspaceId, zone: 'Africa/Cairo' },
  allowedPeople: [{ id: memberId, displayName: 'Ahmed' }, { id: anotherMemberId, displayName: 'Salma' }],
};
const input = { projectId, brief: 'جهز عرض الأسعار وراجعه مع أحمد', desiredDueAt: dueAt, allowedPersonIds: [memberId] };
const proposal = {
  objective: 'Review the pricing deck',
  tasks: [
    { key: 'prepare', title: 'Prepare pricing', assigneeId: memberId, criteria: ['Price sheet attached'], deadline: 'objective' },
    { key: 'review', title: 'Review pricing', assigneeId: null, criteria: [], deadline: 'unresolved' },
  ],
  dependencies: [{ prerequisite: 'prepare', dependent: 'review' }],
  questions: ['Who should review the pricing?'],
};

type Reply = { actualModelId?: string; text: string; functionCalls?: { name: string; args: Record<string, unknown> }[] };
const textReply = (value: unknown): Reply => ({ text: JSON.stringify(value) });
function planner(...replies: (Reply | Error)[]) {
  return plannerWithModel('configured-model', ...replies);
}

function plannerWithModel(modelId: string, ...replies: (Reply | Error)[]) {
  const calls: DraftModelRequest[] = [];
  const instance = new ObjectiveDraftPlanner({
    modelId,
    model: {
      async generateOnce(request: DraftModelRequest) {
        calls.push(request);
        const reply = replies.shift();
        if (!reply || reply instanceof Error) throw reply ?? new Error('unexpected model call');
        return { ...reply, actualModelId: reply.actualModelId ?? modelId };
      },
    },
  });
  return { instance, calls };
}

async function inputError(promise: Promise<unknown>) {
  try {
    await promise;
    return undefined;
  } catch (error) {
    if (!(error instanceof ObjectiveDraftInputError)) throw error;
    return error.code;
  }
}

describe('objective draft planner', () => {
  test('uses closed configured model options and projects unresolved decisions without activation', async () => {
    const rawReply = ' \n' + JSON.stringify(proposal, null, 2) + '\n';
    const { instance, calls } = planner({ text: rawReply });
    const result = await instance.proposeObjective(context, input);
    expect(result.status).toBe('draft');
    if (result.status !== 'draft') return;
    expect(result.draft).toMatchObject({
      state: 'draft', activation: 'approval_required', workspaceId, projectId, proposedBy: ownerId,
      zone: 'Africa/Cairo', desiredDueAt: dueAt, objective: 'Review the pricing deck',
      narrativeAuthority: 'unconfirmed_model_proposal',
      tasks: [
        { key: 'prepare', assigneeId: memberId, dueAt, deadlineSource: 'owner_confirmed', unresolved: ['criteria'] },
        { key: 'review', assigneeId: null, dueAt: null, deadlineSource: 'unresolved', unresolved: ['assignee', 'due_date', 'criteria'] },
      ],
      dependencies: proposal.dependencies,
      questions: proposal.questions,
      provenance: { modelId: 'configured-model', skillVersion: 1, attempts: 1 },
    });
    expect(calls).toHaveLength(1);
    const sent = calls[0];
    if (!sent) throw new Error('draft model request not captured');
    expect(result.draft.provenance.templateHash).toBe(createHash('sha256').update(sent.systemInstruction).digest('hex'));
    expect(result.draft.provenance.outputHash).toBe(createHash('sha256').update(rawReply).digest('hex'));
    expect(calls[0]).toMatchObject({ modelId: 'configured-model', responseFormat: 'json', temperature: 0 });
    expect(calls[0]).not.toHaveProperty('functionDeclarations');
    expect(calls[0]).not.toHaveProperty('googleSearch');
    expect(calls[0]?.inputJson).not.toContain(anotherMemberId);
  });

  test('validates owner, project scope, and request allowlist before the model can run', async () => {
    const { instance, calls } = planner();
    expect(await inputError(instance.proposeObjective({ ...context, principal: { ...context.principal, role: 'member' } }, input))).toBe('owner_required');
    expect(await inputError(instance.proposeObjective({ ...context, project: { ...context.project, workspaceId: crypto.randomUUID() } }, input))).toBe('scope_mismatch');
    expect(await inputError(instance.proposeObjective(context, { ...input, ownerId }))).toBe('invalid_input');
    expect(await inputError(instance.proposeObjective(context, { ...input, allowedPersonIds: [crypto.randomUUID()] }))).toBe('invalid_input');
    expect(await inputError(instance.proposeObjective(context, { ...input, desiredDueAt: 12.3 }))).toBe('invalid_input');
    expect(await inputError(instance.proposeObjective(context, { ...input, brief: '  ' }))).toBe('invalid_input');
    expect(calls).toHaveLength(0);
  });

  test('does not let an unresolved due date become a model-chosen timestamp', async () => {
    const { instance } = planner(textReply(proposal));
    const result = await instance.proposeObjective(context, { projectId, brief: 'Review the offer tomorrow' });
    expect(result.status).toBe('draft');
    if (result.status !== 'draft') return;
    expect(result.draft.desiredDueAt).toBeNull();
    expect(result.draft.tasks[0]).toMatchObject({ dueAt: null, deadlineSource: 'unresolved', unresolved: ['due_date', 'criteria'] });
  });

  test('tries at most one schema correction without echoing the invalid model output', async () => {
    const rejected = { ...proposal, tasks: [{ ...proposal.tasks[0], assigneeId: anotherMemberId }], arbitraryField: 'untrusted-output-marker' };
    const { instance, calls } = planner(textReply(rejected), textReply(proposal));
    const result = await instance.proposeObjective(context, input);
    expect(result.status).toBe('draft');
    if (result.status !== 'draft') return;
    expect(result.draft.provenance.attempts).toBe(2);
    expect(calls).toHaveLength(2);
    expect(JSON.stringify(calls[1])).not.toContain('untrusted-output-marker');
  });

  test.each([
    { ...proposal, activation: 'active' },
    { ...proposal, tasks: [{ ...proposal.tasks[0], assigneeId: anotherMemberId }] },
    { ...proposal, tasks: [{ ...proposal.tasks[0], criteria: Array.from({ length: 11 }, () => 'too many') }] },
    { ...proposal, tasks: [{ ...proposal.tasks[0], dueAt }] },
    { ...proposal, tasks: [proposal.tasks[0], proposal.tasks[0]] },
    { ...proposal, dependencies: [{ prerequisite: 'prepare', dependent: 'missing' }] },
    { ...proposal, dependencies: [{ prerequisite: 'prepare', dependent: 'review' }, { prerequisite: 'review', dependent: 'prepare' }] },
  ])('defers a repeatedly invalid typed proposal', async invalid => {
    const { instance, calls } = planner(textReply(invalid), textReply(invalid), textReply(proposal));
    expect(await instance.proposeObjective(context, input)).toEqual({ status: 'deferred', reason: 'invalid_proposal', attempts: 2 });
    expect(calls).toHaveLength(2);
  });

  test('fails closed on model failure without another attempt or leaked error', async () => {
    const { instance, calls } = planner(new Error('401 secret diagnostic'), textReply(proposal));
    expect(await instance.proposeObjective(context, input)).toEqual({ status: 'deferred', reason: 'model_unavailable', attempts: 1 });
    expect(calls).toHaveLength(1);
  });

  test('redacts input before calling the configured model and rejects output that proposes tool calls', async () => {
    const fragment = ['sk', 'syntheticvalue'.repeat(4)].join('-');
    const reply = { ...textReply(proposal), functionCalls: [{ name: 'send_message', args: {} }] };
    const { instance, calls } = planner(reply, reply);
    expect(await instance.proposeObjective(context, { ...input, brief: `Review this offer. ${fragment}` })).toEqual({
      status: 'deferred', reason: 'invalid_proposal', attempts: 2,
    });
    expect(calls).toHaveLength(2);
    for (const call of calls) {
      const supplied: unknown = JSON.parse(call.inputJson);
      expect(supplied).toMatchObject({ brief: 'Review this offer. [REDACTED_CREDENTIAL]' });
      expect(call.inputJson).not.toContain(fragment);
    }
  });
});

test('fails closed instead of attributing a response from a substituted model to the configured model', async () => {
  const { instance, calls } = planner({ ...textReply(proposal), actualModelId: 'unapproved-model' }, textReply(proposal));
  expect(await instance.proposeObjective(context, input)).toEqual({
    status: 'deferred', reason: 'model_unavailable', attempts: 1,
  });
  expect(calls).toHaveLength(1);
});

test('only a trusted explicit no-deadline statement may suppress unresolved dates', async () => {
  const output = textReply({ ...proposal, tasks: [{ ...proposal.tasks[0], deadline: 'none' }], dependencies: [] });
  const { instance, calls } = planner(output, output);
  const noDate = { projectId, brief: 'Review it tomorrow' };
  const unresolved = await instance.proposeObjective(context, noDate);
  const confirmed = await instance.proposeObjective(context, { ...noDate, brief: 'Review it whenever ready', deadlineNotRequired: true });
  expect(unresolved.status === 'draft' && unresolved.draft.tasks[0]?.unresolved).toEqual(['due_date', 'criteria']);
  expect(confirmed.status === 'draft' && confirmed.draft.tasks[0]?.unresolved).toEqual(['criteria']);
  expect(confirmed.status === 'draft' && confirmed.draft.tasks[0]?.deadlineSource).toBe('owner_no_deadline');
  expect(await inputError(instance.proposeObjective(context, { ...input, deadlineNotRequired: true }))).toBe('invalid_input');
  expect(calls).toHaveLength(2);
});

test('model prose and guessed criteria stay labeled suggestions, not owner decisions', async () => {
  const { instance } = planner(textReply({
    ...proposal,
    objective: 'Submit by 2030-04-22',
    questions: ['Would tomorrow at 2 pm work?'],
    tasks: [
      { ...proposal.tasks[0], title: 'Finish next Monday', criteria: ['Proof delivered by 2 pm'], deadline: 'none' },
      proposal.tasks[1],
    ],
  }));
  const result = await instance.proposeObjective(context, { projectId, brief: 'Review the pricing deck' });
  expect(result.status).toBe('draft');
  if (result.status !== 'draft') return;
  expect(result.draft).toMatchObject({
    narrativeAuthority: 'unconfirmed_model_proposal',
    desiredDueAt: null,
    objective: 'Submit by 2030-04-22',
  });
  expect(result.draft.tasks[0]).toMatchObject({
    suggestedCriteria: ['Proof delivered by 2 pm'],
    title: 'Finish next Monday',
    dueAt: null,
    deadlineSource: 'unresolved',
    unresolved: ['due_date', 'criteria'],
  });
  expect(result.draft.tasks[0]).not.toHaveProperty('criteria');
});

test('separates invalid server model configuration from invalid owner input', async () => {
  const { instance, calls } = plannerWithModel(' ', textReply(proposal));
  expect(await instance.proposeObjective(context, input)).toEqual({
    status: 'deferred', reason: 'invalid_model_configuration', attempts: 0,
  });
  expect(await inputError(instance.proposeObjective(context, { ...input, brief: '' }))).toBe('invalid_input');
  expect(calls).toHaveLength(0);
});
