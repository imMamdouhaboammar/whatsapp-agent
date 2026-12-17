import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { FastDecisionStore } from '../src/ai/fast-decision/observation-store';
import { FastDecisionCircuitBreaker, getFastDecisionTask, promotionChecklist, resolveEffectiveState } from '../src/ai/fast-decision/tasks';

const task = getFastDecisionTask('model_route');
if (!task) throw new Error('Expected model-route task');
const ready = { jevConfigured: true, routerEnabled: true };

test('external comparison stays off until the owner explicitly opts in', () => {
  expect(resolveEffectiveState(task, ready).state).toBe('off');
  expect(resolveEffectiveState(task, { ...ready, stored: 'observing' }).state).toBe('off');
  expect(resolveEffectiveState(task, { ...ready, stored: 'observing', ownerOptIn: true }).state).toBe('observing');
  expect(resolveEffectiveState(task, { ...ready, stored: 'observing', ownerOptIn: true, envOverride: 'bogus' }).state).toBe('off');
});

test('truthy configuration values are not owner authorization or verified evidence', () => {
  expect(resolveEffectiveState(task, { ...ready, stored: 'observing', ownerOptIn: 'false' }).state).toBe('off');
  expect(resolveEffectiveState(task, { ...ready, stored: 'deciding', ownerOptIn: true, promotionVerified: 'true' }).state).toBe('observing');
});

test('environment cannot promote, and stored promotion still needs explicit verified evidence', () => {
  expect(resolveEffectiveState(task, { ...ready, ownerOptIn: true, envOverride: 'deciding' }).state).toBe('off');
  expect(resolveEffectiveState(task, { ...ready, ownerOptIn: true, stored: 'deciding' }).state).toBe('observing');
  expect(resolveEffectiveState(task, { ...ready, ownerOptIn: true, stored: 'deciding', promotionVerified: true }).state).toBe('deciding');
  expect(resolveEffectiveState(task, { ...ready, ownerOptIn: true, stored: 'deciding', promotionVerified: true, envOverride: 'off' }).state).toBe('off');
});

test('the circuit breaker reserves one half-open probe and ignores previous-generation results', () => {
  let now = 1_000;
  const breaker = new FastDecisionCircuitBreaker({ failureThreshold: 1, cooldownMs: 10, now: () => now });
  const slowSuccess = breaker.acquire();
  const slowFailure = breaker.acquire();
  breaker.acquire()?.settle('failure');
  expect(breaker.acquire()).toBeNull();
  slowSuccess?.settle('success');
  expect(breaker.snapshot().state).toBe('open');
  now += 10;
  const probe = breaker.acquire();
  expect(probe).not.toBeNull();
  expect(breaker.acquire()).toBeNull();
  slowFailure?.settle('failure');
  expect(breaker.snapshot().state).toBe('half_open');
  expect(breaker.acquire()).toBeNull();
  probe?.settle('success');
  expect(breaker.snapshot().state).toBe('closed');
  probe?.settle('failure');
  expect(breaker.snapshot().state).toBe('closed');
});

test('failing the probe starts a fresh cooldown without admitting a competing probe', () => {
  let now = 1_000;
  const breaker = new FastDecisionCircuitBreaker({ failureThreshold: 1, cooldownMs: 10, now: () => now });
  breaker.acquire()?.settle('failure');
  now += 10;
  const probe = breaker.acquire();
  expect(probe).not.toBeNull();
  probe?.settle('failure');
  expect(breaker.acquire()).toBeNull();
  now += 9;
  expect(breaker.acquire()).toBeNull();
  now += 1;
  expect(breaker.acquire()).not.toBeNull();
});

test('promotion checklist requires a closed circuit, including after a cooldown', () => {
  const comparison = { jevConfigured: true, compared30d: 30, concordanceRate30d: 0.95, coverageRate30d: 0 };
  expect(promotionChecklist(task, { ...comparison, breakerState: 'half_open' }).blockers).toContain('circuit_open');
  expect(promotionChecklist(task, { ...comparison, breakerState: 'closed' }).blockers).toEqual([]);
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
