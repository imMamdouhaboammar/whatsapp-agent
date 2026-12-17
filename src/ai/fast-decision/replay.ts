import { isRecord } from '../../domain/sqlite-values';
import type { FastDecisionStore } from './observation-store';
import {
  FastDecisionCircuitBreaker,
  getFastDecisionTask,
  type FastDecisionCoverageReason,
  type FastDecisionTask,
} from './tasks';

const FIXTURES = new Map([
  ['greeting', { taskId: 'model_route', text: 'Good morning!', incumbent: 'trivial' }],
  ['stock-question', { taskId: 'model_route', text: 'Is the blue notebook still in stock?', incumbent: 'standard' }],
  ['distress', { taskId: 'sentiment_handoff', text: 'I am angry about the damaged order.', incumbent: 'handoff' }],
  ['ordinary-request', { taskId: 'manipulation_signal', text: 'Could you show me the available colors?', incumbent: 'clear' }],
]);

type LocalEvaluator = (fixture: { taskId: string; text: string }, signal: AbortSignal) => Promise<unknown>;
type ReplayEvidence =
  | { jevVerdict: string; jevConfidence: number }
  | { coverageReason: FastDecisionCoverageReason };
type ReplayStatus = 'recorded' | 'unknown_fixture' | 'busy' | 'circuit_open';
const EVALUATOR_FAILURE = Symbol('evaluator_failure');
const DEADLINE = Symbol('deadline');
const MAX_PENDING = 2;

function parseEvidence(response: unknown, task: FastDecisionTask): ReplayEvidence {
  if (response === DEADLINE) return { coverageReason: 'timeout' };
  if (response === EVALUATOR_FAILURE) return { coverageReason: 'router_error' };
  if (!isRecord(response)) return { coverageReason: 'invalid_response' };
  const { choice, confidence } = response;
  if (typeof choice !== 'string' || !task.outcomes.includes(choice) ||
    typeof confidence !== 'number' || !Number.isFinite(confidence) ||
    confidence < 0 || confidence > 1) return { coverageReason: 'invalid_response' };
  if (confidence < task.confidenceThreshold) return { coverageReason: 'low_confidence' };
  return { jevVerdict: choice, jevConfidence: confidence };
}

/** Offline, synthetic fixtures only; this adapter is not wired to live turns or providers. */
export class FastDecisionReplay {
  private readonly breaker = new FastDecisionCircuitBreaker();
  private readonly timeoutMs: number;
  private pending = 0;

  constructor(
    private readonly store: FastDecisionStore,
    private readonly evaluate: LocalEvaluator,
    options: { timeoutMs?: number } = {},
  ) {
    this.timeoutMs = options.timeoutMs ?? 250;
    if (!Number.isInteger(this.timeoutMs) || this.timeoutMs < 1 || this.timeoutMs > 1_000) {
      throw new RangeError('Invalid replay deadline');
    }
  }

  async run(fixtureId: string): Promise<ReplayStatus> {
    const fixture = FIXTURES.get(fixtureId);
    if (!fixture) return 'unknown_fixture';
    const task = getFastDecisionTask(fixture.taskId);
    if (!task || !task.outcomes.includes(fixture.incumbent)) throw new Error('Invalid built-in replay fixture');
    if (this.pending >= MAX_PENDING) return 'busy';
    const permit = this.breaker.acquire();
    if (!permit) return 'circuit_open';

    const controller = new AbortController();
    const startedAt = performance.now();
    const deadline = Promise.withResolvers<typeof DEADLINE>();
    const timer = setTimeout(() => {
      deadline.resolve(DEADLINE);
      controller.abort();
    }, this.timeoutMs);
    this.pending += 1;
    const evaluation = Promise.resolve()
      .then(() => this.evaluate({ taskId: fixture.taskId, text: fixture.text }, controller.signal))
      .catch(() => EVALUATOR_FAILURE)
      .finally(() => { this.pending -= 1; });

    let evidence: ReplayEvidence;
    try {
      const response = await Promise.race([evaluation, deadline.promise]);
      const elapsed = performance.now() - startedAt;
      if (elapsed >= this.timeoutMs || response === DEADLINE) {
        controller.abort();
        evidence = { coverageReason: 'timeout' };
      } else {
        evidence = parseEvidence(response, task);
      }
    } catch {
      evidence = { coverageReason: 'router_error' };
    } finally {
      clearTimeout(timer);
    }
    permit.settle('coverageReason' in evidence && evidence.coverageReason !== 'low_confidence' ? 'failure' : 'success');
    this.store.record({
      ...evidence,
      taskId: task.id,
      mode: 'replay',
      incumbentVerdict: fixture.incumbent,
      effectiveOutcome: fixture.incumbent,
      latencyMs: Math.min(this.timeoutMs, performance.now() - startedAt),
    });
    return 'recorded';
  }
}
