import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { setImmediate } from 'node:timers/promises';
import { FastDecisionStore } from '../src/ai/fast-decision/observation-store';
import { FastDecisionReplay } from '../src/ai/fast-decision/replay';

test('synthetic replay never passes caller text or the incumbent answer to evaluation', async () => {
  using db = new Database(':memory:');
  const store = new FastDecisionStore(db);
  const replay = new FastDecisionReplay(store, (input) => {
    expect(Object.keys(input).toSorted()).toEqual(['taskId', 'text']);
    expect(input).toEqual({ taskId: 'model_route', text: 'Good morning!' });
    return Promise.resolve({ choice: 'complex', confidence: 0.9 });
  });
  const request = { fixture: 'greeting', text: 'private customer message', incumbent: 'standard' };
  expect(await replay.run(request.fixture)).toBe('recorded');
  expect(store.recent('model_route')).toMatchObject([
    { mode: 'replay', incumbentVerdict: 'trivial', effectiveOutcome: 'trivial', agreed: false },
  ]);
  expect(store.stats('model_route', 0, Date.now()).observations).toBe(0);
  expect(store.stats('model_route', 0, Date.now(), 'replay').compared).toBe(1);
  expect(await replay.run('toString')).toBe('unknown_fixture');
});

test('replay records abstention rather than manufactured agreement for low confidence', async () => {
  using db = new Database(':memory:');
  const store = new FastDecisionStore(db);
  const replay = new FastDecisionReplay(store, () => Promise.resolve({ choice: 'trivial', confidence: 0.2 }));
  expect(await replay.run('greeting')).toBe('recorded');
  expect(store.recent('model_route')).toMatchObject([
    { mode: 'replay', agreed: null, covered: true, coverageReason: 'low_confidence' },
  ]);
});

test('deadline signals cancellation and never frees capacity while a stalled evaluator is still running', async () => {
  using db = new Database(':memory:');
  const store = new FastDecisionStore(db);
  let aborts = 0;
  let calls = 0;
  const pending = Promise.withResolvers<unknown>();
  const replay = new FastDecisionReplay(store, (_input, signal) => {
    calls += 1;
    signal.addEventListener('abort', () => { aborts += 1; }, { once: true });
    return calls <= 2 ? pending.promise : Promise.resolve({ choice: 'trivial', confidence: 0.99 });
  }, { timeoutMs: 20 });
  const first = replay.run('greeting');
  const second = replay.run('greeting');
  expect(await replay.run('greeting')).toBe('busy');
  expect(await Promise.all([first, second])).toEqual(['recorded', 'recorded']);
  expect(aborts).toBe(2);
  expect(await replay.run('greeting')).toBe('busy');
  pending.resolve({ choice: 'trivial', confidence: 1 });
  await setImmediate();
  expect(store.stats('model_route', 0, Date.now(), 'replay')).toMatchObject({ observations: 2, compared: 0, coverageCount: 2 });
  expect(await replay.run('greeting')).toBe('recorded');
  expect(calls).toBe(3);
});

test('replay never stores evaluator exception messages or unknown response values', async () => {
  using db = new Database(':memory:');
  const store = new FastDecisionStore(db);
  const privateValue = 'sensitive free text';
  const thrown = new FastDecisionReplay(store, () => Promise.reject(new Error(privateValue)));
  const invalid = new FastDecisionReplay(store, () => Promise.resolve({ choice: privateValue, confidence: 1 }));
  await thrown.run('greeting');
  await invalid.run('greeting');
  const rows = store.recent('model_route');
  expect(rows.map(row => row.coverageReason)).toEqual(['invalid_response', 'router_error']);
  expect(JSON.stringify(rows)).not.toContain(privateValue);
});
