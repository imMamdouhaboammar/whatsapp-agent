import { expect, test } from 'bun:test';
import { advanceDialogue, startDialogue } from '../../src/agent/team-coordinator/dialogue';

const id = () => crypto.randomUUID();
const now = Date.parse('2026-12-04T10:00:00Z');
const eta = now + 3600000;
const scope = { workspaceId: id(), projectId: id(), objectiveId: id(), taskId: id(), memberId: id() };
const route = { ...scope, kind: 'team' as const, taskRevision: 2, enrollmentRevision: 3 };
const ownerId = id();
const episodeId = id();
const instructionId = id();
const guidance = { ...scope, instructionId, approvedBy: ownerId, revision: 1, policyRevision: 4, grantRevision: 5,
  text: 'اعتمد نسخة الشعار الموجودة في مجلد البريف', expiresAt: now + 7200000 };
const authority = { route, episodeId, ownerId, policyRevision: 4, grantRevision: 5, authorized: true,
  approvedInstructionIds: [instructionId], taskState: 'in_progress' as const };
const source = (turn: number) => ({ sourceId: 'wamid.synthetic-' + String(turn), observedAt: now + turn * 1000 });


test('five turns collect known facts without reasking, use exact guidance, and only request evidence for done', () => {
  let state = startDialogue(authority, 6);
  const turn = (index: number, interpretation: unknown) => {
    const result = advanceDialogue(state, authority, source(index), interpretation, now + 10000, () => guidance);
    state = result.state;
    return result.proposal;
  };
  expect(turn(1, { kind: 'progress', remaining: 'آخر تصميمين' })).toEqual({ kind: 'ask', field: 'eta' });
  expect(turn(2, { kind: 'progress', eta })).toEqual({ kind: 'ask', field: 'blocker' });
  expect(turn(3, { kind: 'progress', blocker: null, nextStep: 'أرسل النسخة للمراجعة' })).toEqual({ kind: 'wait' });
  expect(turn(4, { kind: 'guidance', instructionId })).toEqual({
    kind: 'draft_guidance', instructionId, revision: guidance.revision, text: guidance.text,
  });
  expect(turn(5, { kind: 'reported_done' })).toEqual({ kind: 'request_evidence' });
  expect(state.facts).toEqual({
    remaining: { value: 'آخر تصميمين', ...source(1) }, eta: { value: eta, ...source(2) },
    blocker: { value: null, ...source(3) }, nextStep: { value: 'أرسل النسخة للمراجعة', ...source(3) },
  });
  expect(state).not.toHaveProperty('taskState');
  expect(turn(6, { kind: 'reported_done' })).toEqual({ kind: 'wait' });
});

test('ambiguous or stale routing performs no lookup or state change, and nonmatching guidance never yields text', () => {
  const initial = startDialogue(authority, 6);
  let reads = 0;
  const otherGuidance = () => { reads++; return { ...guidance, projectId: id() }; };
  const ask = { kind: 'guidance', instructionId };
  const unresolved = advanceDialogue(initial, { ...authority, route: { kind: 'unresolved' } },
    source(1), ask, now + 10000, otherGuidance);
  expect(unresolved).toEqual({ state: initial, proposal: { kind: 'unresolved' } });
  const stale = advanceDialogue(initial, { ...authority, route: { ...route, taskRevision: 3 } },
    source(1), ask, now + 10000, otherGuidance);
  expect(stale.state).toEqual(initial);
  const disallowed = advanceDialogue(initial, { ...authority, approvedInstructionIds: [] },
    source(1), ask, now + 10000, otherGuidance);
  expect(disallowed.proposal).toEqual({ kind: 'owner_review', reason: 'guidance_not_approved' });
  expect(reads).toBe(0);
  const mismatched = advanceDialogue(initial, authority, source(1), ask, now + 10000, otherGuidance);
  expect(mismatched.proposal).toEqual({ kind: 'owner_review', reason: 'guidance_not_approved' });
  expect(reads).toBe(1);
  const malformed = advanceDialogue(initial, authority, source(1), { kind: 'progress', remaining: '2', taskComplete: true },
    now + 10000, otherGuidance);
  expect(malformed.state).toEqual(initial);
});

test('two-turn cap escalates once; duplicate and out-of-order input do not use the budget or replace facts', () => {
  const initial = startDialogue(authority, 2);
  const apply = (state: typeof initial, index: number, data: unknown) =>
    advanceDialogue(state, authority, source(index), data, now + 10000, () => guidance);
  const one = apply(initial, 2, { kind: 'progress', eta });
  expect(apply(one.state, 2, { kind: 'progress', eta: eta + 10 }).state).toEqual(one.state);
  expect(apply(one.state, 1, { kind: 'progress', eta: eta + 100 }).state).toEqual(one.state);
  const two = apply(one.state, 3, { kind: 'progress', remaining: 'آخر تصميم' });
  expect(two.state.turns).toBe(2);
  const limit = apply(two.state, 4, { kind: 'reported_done' });
  expect(limit.proposal).toEqual({ kind: 'escalate', reason: 'turn_budget' });
  expect(apply(limit.state, 5, { kind: 'guidance', instructionId }).proposal).toEqual({ kind: 'wait' });
  expect(limit.state.facts.eta?.value).toBe(eta);
});

test('retains only normalized evidence fields, never the source message body', () => {
  const initial = startDialogue(authority);
  const transportEnvelope = { ...source(1), text: 'Private synthetic transport message', metadata: { noisy: true } };
  const result = advanceDialogue(initial, authority, transportEnvelope,
    { kind: 'progress', remaining: 'آخر ملف' }, now + 10000, () => guidance);
  expect(result.state.facts.remaining).toEqual({ ...source(1), value: 'آخر ملف' });
});
