import { createHash } from 'node:crypto';
import { expect, test } from 'bun:test';
import { projectDraftForReview } from '../../src/agent/team-coordinator/draft-review-projection';
import { ObjectiveDraftPlanner, type DraftModelRequest } from '../../src/agent/team-coordinator/planner';

const id = () => crypto.randomUUID();

async function failure(result: Promise<unknown>): Promise<unknown> {
  try { await result; return undefined; }
  catch (error) { return error; }
}

function fixture() {
  const workspaceId = id();
  const context = {
    principal: { role: 'owner', id: id(), workspaceId },
    project: { id: id(), workspaceId, zone: 'Africa/Cairo' },
    allowedPeople: [{ id: id(), displayName: '  Dana  ' }, { id: id(), displayName: 'Unselected person' }],
  };
  const selected = context.allowedPeople[0];
  if (!selected) throw new Error('Fixture assignee missing');
  const sampleCredential = ['sk', 'a'.repeat(32)].join('-');
  const request = {
    projectId: context.project.id, brief: `  Review the synthetic report. token: ${sampleCredential}  `,
    desiredDueAt: 1_800_000_000_000, allowedPersonIds: [selected.id],
  };
  const calls: DraftModelRequest[] = [];
  const modelId = 'synthetic-planner';
  const response = JSON.stringify({
    objective: 'Review the synthetic report',
    tasks: [{ key: 'review', title: 'Check it', assigneeId: selected.id, criteria: ['Numbers match'], deadline: 'objective' }],
    dependencies: [], questions: [],
  });
  let unavailable = false;
  const setup = () => new ObjectiveDraftPlanner({ modelId, model: {
    generateOnce(input) {
      calls.push(input);
      return unavailable ? Promise.reject(new Error('fixture unavailable'))
        : Promise.resolve({ actualModelId: modelId, text: response });
    },
  } });
  return { planner: setup(), setup, context, request, calls, selected, sampleCredential,
    failModel: () => { unavailable = true; } };
}

test('preparation creates immutable scoped facts and hashes the exact normalized adapter bytes', async () => {
  const { planner, context, request, calls, selected, sampleCredential } = fixture();
  const expectedScope = { principal: { ...context.principal }, project: { ...context.project } };
  const prepared = planner.prepareObjective(context, request);
  const facts = prepared.reviewContext;
  expect(facts).toEqual({ ...expectedScope, allowedPersonIds: [selected.id], desiredDueAt: request.desiredDueAt,
    deadlineNotRequired: false });
  expect(calls).toHaveLength(0);
  for (const value of [prepared, facts, facts.principal, facts.project, facts.allowedPersonIds]) {
    expect(Object.isFrozen(value)).toBe(true);
  }
  expect(JSON.stringify(prepared)).not.toMatch(/Dana|Review the synthetic report|brief|inputJson|Unselected person/);

  const admittedId = selected.id;
  const admittedDate = request.desiredDueAt;
  selected.displayName = 'Changed';
  context.principal.id = id();
  context.project.zone = 'UTC';
  request.brief = 'Changed';
  request.desiredDueAt++;
  request.allowedPersonIds[0] = id();

  const result = await planner.proposePreparedObjective(prepared);
  expect(result.status).toBe('draft');
  const sent = calls[0]?.inputJson;
  expect(sent).toBe(JSON.stringify({
    brief: 'Review the synthetic report. token: [REDACTED_CREDENTIAL]', desiredDueAt: admittedDate,
    deadlineNotRequired: false, allowedPeople: [{ id: admittedId, displayName: 'Dana' }], zone: expectedScope.project.zone,
  }));
  expect(sent).not.toContain(sampleCredential);
  const digest = createHash('sha256').update(JSON.stringify([
    'tc-draft-request-v1', expectedScope.principal.workspaceId, expectedScope.project.id, expectedScope.principal.id, sent,
  ])).digest('hex');
  expect(prepared.requestDigest).toBe(digest);
  if (result.status !== 'draft') throw new Error('Expected fake draft');
  const projection = projectDraftForReview(facts, result.draft);
  expect(projection?.tasks[0]?.dueAt).toBe(admittedDate);
  expect(projection?.tasks[0]?.assigneeId).toBe(admittedId);
  expect(projection?.proposedBy).toBe(expectedScope.principal.id);
});

test('rejects forged, copied, foreign-instance, and already-used handles before any adapter call', async () => {
  const { planner, context, request, setup, calls } = fixture();
  const prepared = planner.prepareObjective(context, request);
  for (const [instance, handle] of [[planner, { ...prepared }], [planner, structuredClone(prepared)], [setup(), prepared]] as const) {
    expect(await failure(instance.proposePreparedObjective(handle))).toMatchObject({ code: 'invalid_prepared_request' });
  }
  expect(calls).toHaveLength(0);
  expect((await planner.proposePreparedObjective(prepared)).status).toBe('draft');
  expect(await failure(planner.proposePreparedObjective(prepared))).toMatchObject({ code: 'invalid_prepared_request' });
  expect(calls).toHaveLength(1);
});

test('digest changes with admitted scope, people, date or exact normalized bytes, not raw equivalent formatting', () => {
  const { planner, context, request, calls } = fixture();
  const initial = planner.prepareObjective(context, request).requestDigest;
  expect(planner.prepareObjective(context, { ...request, brief: request.brief.trim(), deadlineNotRequired: false })
    .requestDigest).toBe(initial);
  const project = { ...context.project, id: id() };
  const workspaceId = id();
  for (const [ctx, input] of [
    [{ ...context, principal: { ...context.principal, id: id() } }, request],
    [{ ...context, project }, { ...request, projectId: project.id }],
    [{ ...context, principal: { ...context.principal, workspaceId }, project: { ...context.project, workspaceId } }, request],
    [{ ...context, project: { ...context.project, zone: 'UTC' } }, request],
    [context, { ...request, allowedPersonIds: [] }],
    [{ ...context, allowedPeople: context.allowedPeople.map(person => ({ id: person.id, displayName: 'renamed' })) }, request],
    [context, { ...request, desiredDueAt: request.desiredDueAt + 1 }],
    [context, { ...request, brief: 'Different owner brief' }],
  ] as const) expect(planner.prepareObjective(ctx, input).requestDigest).not.toBe(initial);
  const unresolved = planner.prepareObjective(context, { ...request, desiredDueAt: null });
  const explicitlyNone = planner.prepareObjective(context, { ...request, desiredDueAt: null, deadlineNotRequired: true });
  expect(unresolved.requestDigest).not.toBe(explicitlyNone.requestDigest);
  expect(explicitlyNone.reviewContext.deadlineNotRequired).toBe(true);
  expect(calls).toHaveLength(0);
});

test('keeps direct propose compatibility and consumes a prepared handle even if its adapter fails', async () => {
  const { planner, context, request, failModel, calls } = fixture();
  expect(() => planner.prepareObjective({ ...context, principal: { ...context.principal, role: 'member' } }, request))
    .toThrow('owner_required');
  expect(() => planner.prepareObjective(context, { ...request, allowedPersonIds: [id()] })).toThrow('invalid_input');
  expect((await planner.proposeObjective(context, request)).status).toBe('draft');
  const prepared = planner.prepareObjective(context, request);
  failModel();
  expect(await planner.proposePreparedObjective(prepared)).toEqual({ status: 'deferred', reason: 'model_unavailable', attempts: 1 });
  expect(await failure(planner.proposePreparedObjective(prepared))).toMatchObject({ code: 'invalid_prepared_request' });
  expect(calls).toHaveLength(2);
});
