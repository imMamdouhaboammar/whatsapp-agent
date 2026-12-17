import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { FastDecisionStore } from '../src/ai/fast-decision/observation-store';
import { FastDecisionCircuitBreaker, getFastDecisionTask, resolveEffectiveState } from '../src/ai/fast-decision/tasks';

const task = getFastDecisionTask('model_route');
if (!task) throw new Error('Expected model-route task');
const ready = { jevConfigured: true, routerEnabled: true };

test('external comparison stays off until the owner explicitly opts in', () => {
  expect(resolveEffectiveState(task, ready).state).toBe('off');
  expect(resolveEffectiveState(task, { ...ready, stored: 'observing' }).state).toBe('off');
  expect(resolveEffectiveState(task, { ...ready, stored: 'observing', ownerOptIn: true }).state).toBe('observing');
  expect(resolveEffectiveState(task, { ...ready, stored: 'observing', ownerOptIn: true, envOverride: 'bogus' }).state).toBe('off');
});

test('environment cannot promote, and stored promotion still needs explicit verified evidence', () => {
  expect(resolveEffectiveState(task, { ...ready, ownerOptIn: true, envOverride: 'deciding' }).state).toBe('off');
  expect(resolveEffectiveState(task, { ...ready, ownerOptIn: true, stored: 'deciding' }).state).toBe('observing');
  expect(resolveEffectiveState(task, { ...ready, ownerOptIn: true, stored: 'deciding', promotionVerified: true }).state).toBe('deciding');
  expect(resolveEffectiveState(task, { ...ready, ownerOptIn: true, stored: 'deciding', promotionVerified: true, envOverride: 'off' }).state).toBe('off');
});

test('the circuit breaker gives only one probe permission after cooldown', () => {
  let now = 1_000;
  const breaker = new FastDecisionCircuitBreaker({ failureThreshold: 1, cooldownMs: 10, now: () => now });
  breaker.recordFailure();
  expect(breaker.allow()).toBe(false);
  now += 10;
  expect(breaker.allow()).toBe(true);
  expect(breaker.allow()).toBe(false);
  breaker.recordSuccess();
  expect(breaker.allow()).toBe(true);
});

test('coverage and replay cannot poison live comparison evidence', () => {
  using db = new Database(':memory:');
  const store = new FastDecisionStore(db);
  const base = { taskId: 'model_route', mode: 'observing' as const, incumbentVerdict: 'trivial', effectiveOutcome: 'trivial', createdAt: 1000 };
  expect(() => store.record({ ...base, agreed: true, covered: true })).toThrow();
  expect(() => store.record({ ...base, jevVerdict: 'complex', jevConfidence: 1, agreed: true })).toThrow();
  expect(() => store.record({ ...base, jevVerdict: 'complex', jevConfidence: 1, effectiveOutcome: 'complex', agreed: false })).toThrow();
  store.record({ ...base, covered: true, coverageReason: 'timeout' });
  store.record({ ...base, mode: 'replay', jevVerdict: 'trivial', jevConfidence: 1 });
  store.record({ ...base, jevVerdict: 'trivial', jevConfidence: 1 });
  expect(store.stats('model_route', 0, 2000)).toMatchObject({ observations: 2, compared: 1, agreed: 1, coverageCount: 1 });
  expect(store.stats('model_route', 0, 2000, 'replay').compared).toBe(1);
});

test('evidence prunes by age without changing the owner decision state', () => {
  using db = new Database(':memory:');
  const store = new FastDecisionStore(db);
  const old = 1_000;
  const now = 36 * 86_400_000;
  const base = { taskId: 'model_route', mode: 'observing' as const, incumbentVerdict: 'trivial', effectiveOutcome: 'trivial', covered: true, coverageReason: 'timeout' as const };
  store.record({ ...base, createdAt: old });
  store.record({ ...base, createdAt: now });
  store.setTaskState('model_route', 'off', { updatedBy: 'owner', now });
  expect(store.pruneExpired(now)).toBe(1);
  expect(store.recent('model_route').map(row => row.createdAt)).toEqual([now]);
  expect(store.rawTaskState('model_route')).toBe('off');
});
