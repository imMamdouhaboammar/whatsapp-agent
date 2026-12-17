/**
 * #456: append-only fast-decision observation store + persisted lifecycle state.
 *
 * Data minimization: an observation holds verdicts, timing and cost only — never message
 * text, chat ids, or contact identifiers — so the ledger carries nothing about a contact.
 * Observations are immutable until their age-bounded retention sweep.
 */
import type { Database } from 'bun:sqlite';
import { runMigrations } from '../../persistence/sqlite/migrations';
import { isRecord } from '../../domain/sqlite-values';
import {
  combineFastDecisionOutcome,
  getFastDecisionTask,
  isLifecycleState,
  type FastDecisionCoverageReason,
  type FastDecisionLifecycleState,
} from './tasks';

export type FastDecisionObservationMode = 'observing' | 'deciding' | 'replay';

export interface FastDecisionObservationInput {
  taskId: string;
  mode: FastDecisionObservationMode;
  jevVerdict?: string;
  jevConfidence?: number;
  incumbentVerdict: string;
  effectiveOutcome: string;
  /** Agreement on the effective outcome; null when Jev produced no verdict (coverage). */
  agreed?: boolean | null;
  covered?: boolean;
  coverageReason?: FastDecisionCoverageReason;
  latencyMs?: number;
  costMicroUsd?: number;
  createdAt?: number;
}

export interface FastDecisionObservation extends Required<Omit<FastDecisionObservationInput, 'jevVerdict' | 'jevConfidence' | 'coverageReason'>> {
  id: string;
  jevVerdict: string | null;
  jevConfidence: number | null;
  coverageReason: FastDecisionCoverageReason | null;
}

export interface FastDecisionTaskState {
  state: FastDecisionLifecycleState;
  updatedBy: string;
  reason?: string;
  updatedAt: number;
}

export interface FastDecisionStats {
  observations: number;
  compared: number;
  agreed: number;
  concordanceRate: number | null;
  coverageCount: number;
  coverageByReason: Record<string, number>;
  coverageRate: number;
  avgLatencyMs: number | null;
  p95LatencyMs: number | null;
  totalCostMicroUsd: number;
  lastObservationAt: number | null;
  truncated: boolean;
}

const RETENTION_MS = 35 * 86_400_000;
const MAX_STATS_ROWS = 20_000;

const COVERAGE_REASONS: ReadonlySet<string> = new Set([
  'timeout', 'http_error', 'low_confidence', 'invalid_response', 'not_configured', 'empty_content',
  'invalid_endpoint', 'invalid_config', 'circuit_open', 'incumbent_covered', 'router_error',
]);

function isCoverageReason(value: string): value is FastDecisionCoverageReason {
  return COVERAGE_REASONS.has(value);
}

function isObservationMode(value: string): value is FastDecisionObservationMode {
  return value === 'observing' || value === 'deciding' || value === 'replay';
}

function rowOf(value: unknown): Record<string, unknown> {
  if (isRecord(value)) return value;
  throw new TypeError('Invalid fast-decision SQLite row');
}

function textOf(row: Record<string, unknown>, column: string): string {
  const value = row[column];
  if (typeof value !== 'string') throw new TypeError(`Invalid fast-decision column: ${column}`);
  return value;
}

function numberOf(row: Record<string, unknown>, column: string): number {
  const value = row[column];
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new TypeError(`Invalid fast-decision column: ${column}`);
  return value;
}

function nullableText(row: Record<string, unknown>, column: string): string | null {
  return row[column] === null ? null : textOf(row, column);
}

function nullableNumber(row: Record<string, unknown>, column: string): number | null {
  return row[column] === null ? null : numberOf(row, column);
}

export class FastDecisionStore {
  constructor(private readonly db: Database) {
    runMigrations(db, 'ai.fast_decision', [
      { version: 1, name: 'baseline', up: () => this.createBaselineSchema() },
    ]);
  }

  private createBaselineSchema(): void {
    this.db.run(`
      CREATE TABLE IF NOT EXISTS fast_decision_observations (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL,
        mode TEXT NOT NULL,
        jev_verdict TEXT,
        jev_confidence REAL,
        incumbent_verdict TEXT NOT NULL,
        effective_outcome TEXT NOT NULL,
        agreed INTEGER,
        covered INTEGER NOT NULL DEFAULT 0,
        coverage_reason TEXT,
        latency_ms INTEGER NOT NULL DEFAULT 0,
        cost_micro_usd INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      )
    `);
    this.db.run('CREATE INDEX IF NOT EXISTS idx_fast_decision_obs_task_time ON fast_decision_observations(task_id, created_at)');
    this.db.run('CREATE INDEX IF NOT EXISTS idx_fast_decision_obs_expiry ON fast_decision_observations(created_at, id)');
    this.db.run(`
      CREATE TABLE IF NOT EXISTS fast_decision_task_states (
        task_id TEXT PRIMARY KEY,
        state TEXT NOT NULL,
        updated_by TEXT NOT NULL,
        reason TEXT,
        updated_at INTEGER NOT NULL
      )
    `);
  }

  /** Append one observation. Validates against the registry contract; never updates history. */
  record(input: FastDecisionObservationInput): string {
    const task = getFastDecisionTask(input.taskId);
    if (!task || !isObservationMode(input.mode)) throw new Error('Invalid fast-decision task or mode');
    if (!task.outcomes.includes(input.incumbentVerdict)) throw new Error('Invalid incumbent verdict');
    const now = input.createdAt ?? Date.now();
    const latency = input.latencyMs ?? 0;
    const cost = input.costMicroUsd ?? 0;
    if (!Number.isSafeInteger(now) || now <= 0 || now > Date.now() + 60_000 ||
        !Number.isFinite(latency) || latency < 0 || latency > 120_000 ||
        !Number.isFinite(cost) || cost < 0 || cost > 100_000_000) throw new Error('Invalid evidence metrics');
    const covered = input.jevVerdict === undefined;
    const confidence = input.jevConfidence;
    if (covered ? (confidence !== undefined || !input.coverageReason || !isCoverageReason(input.coverageReason))
      : (!task.outcomes.includes(input.jevVerdict ?? '') || typeof confidence !== 'number' ||
        !Number.isFinite(confidence) || confidence < task.confidenceThreshold || confidence > 1 ||
        input.coverageReason !== undefined)) throw new Error('Invalid candidate evidence');
    const hypothetical = combineFastDecisionOutcome(task, input.incumbentVerdict, input.jevVerdict ?? null);
    const effective = input.mode === 'deciding' ? hypothetical : input.incumbentVerdict;
    const agreed = covered ? null : hypothetical === input.incumbentVerdict;
    if (input.effectiveOutcome !== effective || (input.agreed !== undefined && input.agreed !== agreed) ||
        (input.covered !== undefined && input.covered !== covered)) throw new Error('Inconsistent comparison evidence');
    const id = `fd_${crypto.randomUUID()}`;
    this.db.prepare(`
      INSERT INTO fast_decision_observations
        (id, task_id, mode, jev_verdict, jev_confidence, incumbent_verdict, effective_outcome,
         agreed, covered, coverage_reason, latency_ms, cost_micro_usd, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      input.taskId,
      input.mode,
      input.jevVerdict ?? null,
      input.jevConfidence ?? null,
      input.incumbentVerdict,
      input.effectiveOutcome,
      agreed === null ? null : agreed ? 1 : 0,
      covered ? 1 : 0,
      input.coverageReason ?? null,
      Math.round(latency),
      Math.round(cost),
      now,
    );
    return id;
  }

  recent(taskId: string, limit = 25): FastDecisionObservation[] {
    const rows = this.db.query(
      'SELECT * FROM fast_decision_observations WHERE task_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?',
    ).all(taskId, Math.min(500, Math.max(1, Math.floor(limit))));
    return rows.map((value) => {
      const row = rowOf(value);
      const agreedRaw = nullableNumber(row, 'agreed');
      const coverageReason = nullableText(row, 'coverage_reason');
      const mode = textOf(row, 'mode');
      if (!isObservationMode(mode)) throw new TypeError(`Invalid fast-decision mode: ${mode}`);
      if (coverageReason !== null && !isCoverageReason(coverageReason)) {
        throw new TypeError(`Invalid fast-decision coverage reason: ${coverageReason}`);
      }
      return {
        id: textOf(row, 'id'),
        taskId: textOf(row, 'task_id'),
        mode,
        jevVerdict: nullableText(row, 'jev_verdict'),
        jevConfidence: nullableNumber(row, 'jev_confidence'),
        incumbentVerdict: textOf(row, 'incumbent_verdict'),
        effectiveOutcome: textOf(row, 'effective_outcome'),
        agreed: agreedRaw === null ? null : agreedRaw === 1,
        covered: numberOf(row, 'covered') === 1,
        coverageReason,
        latencyMs: numberOf(row, 'latency_ms'),
        costMicroUsd: numberOf(row, 'cost_micro_usd'),
        createdAt: numberOf(row, 'created_at'),
      };
    });
  }

  /**
   * Window stats. Without a mode filter this is the live window (observing + deciding);
   * replay rows are counted only when mode='replay' is asked for explicitly.
   */
  stats(taskId: string, sinceMs: number, untilMs: number, mode?: FastDecisionObservationMode): FastDecisionStats {
    const modeClause = mode ? 'mode = ?' : "mode IN ('observing', 'deciding')";
    if (!Number.isSafeInteger(sinceMs) || !Number.isSafeInteger(untilMs) || sinceMs > untilMs) {
      throw new Error('Invalid evidence window');
    }
    const since = Math.max(sinceMs, untilMs - RETENTION_MS);
    const params: (string | number)[] = mode ? [taskId, mode, since, untilMs] : [taskId, since, untilMs];
    const rows = this.db.query(
      `SELECT agreed, covered, coverage_reason, latency_ms, cost_micro_usd, created_at
       FROM fast_decision_observations
       WHERE task_id = ? AND ${modeClause} AND created_at >= ? AND created_at <= ?
       ORDER BY created_at DESC, rowid DESC LIMIT ${MAX_STATS_ROWS + 1}`,
    ).all(...params);
    const truncated = rows.length > MAX_STATS_ROWS;
    if (truncated) rows.pop();
    let compared = 0;
    let agreed = 0;
    let coverageCount = 0;
    let totalCost = 0;
    let lastObservationAt: number | null = null;
    const coverageByReason: Record<string, number> = Object.create(null);
    const latencies: number[] = [];
    for (const value of rows) {
      const row = rowOf(value);
      const agreedRaw = nullableNumber(row, 'agreed');
      if (agreedRaw !== null) {
        compared += 1;
        if (agreedRaw === 1) agreed += 1;
      }
      if (numberOf(row, 'covered') === 1) {
        coverageCount += 1;
        const classification = nullableText(row, 'coverage_reason');
        const reason = classification && isCoverageReason(classification) ? classification : 'router_error';
        coverageByReason[reason] = (coverageByReason[reason] ?? 0) + 1;
      }
      totalCost += numberOf(row, 'cost_micro_usd');
      latencies.push(numberOf(row, 'latency_ms'));
      const createdAt = numberOf(row, 'created_at');
      if (lastObservationAt === null || createdAt > lastObservationAt) lastObservationAt = createdAt;
    }
    latencies.sort((a, b) => a - b);
    const observations = rows.length;
    return {
      observations,
      compared,
      agreed,
      concordanceRate: compared === 0 ? null : agreed / compared,
      coverageCount,
      coverageByReason,
      coverageRate: observations === 0 ? 0 : coverageCount / observations,
      avgLatencyMs: latencies.length === 0 ? null : latencies.reduce((sum, v) => sum + v, 0) / latencies.length,
      p95LatencyMs: latencies.length === 0 ? null : latencies[Math.min(latencies.length - 1, Math.ceil(latencies.length * 0.95) - 1)] ?? null,
      totalCostMicroUsd: totalCost,
      lastObservationAt,
      truncated,
    };
  }

  pruneExpired(now = Date.now()): number {
    if (!Number.isSafeInteger(now) || now < RETENTION_MS) return 0;
    return this.db.run(`
      DELETE FROM fast_decision_observations WHERE id IN (
        SELECT id FROM fast_decision_observations WHERE created_at <= ? ORDER BY created_at, id LIMIT 1000
      )
    `, [now - RETENTION_MS]).changes;
  }

  getTaskState(taskId: string): FastDecisionTaskState | undefined {
    const value = this.db.query('SELECT * FROM fast_decision_task_states WHERE task_id = ?').get(taskId);
    if (value === null || value === undefined) return undefined;
    const row = rowOf(value);
    const state = textOf(row, 'state');
    if (!isLifecycleState(state)) return { state: 'off', updatedBy: textOf(row, 'updated_by'), updatedAt: numberOf(row, 'updated_at') };
    const reason = nullableText(row, 'reason');
    return {
      state,
      updatedBy: textOf(row, 'updated_by'),
      ...(reason === null ? {} : { reason }),
      updatedAt: numberOf(row, 'updated_at'),
    };
  }

  /** Raw stored state value (may be invalid after external tampering); the resolver fails closed on it. */
  rawTaskState(taskId: string): string | undefined {
    const value = this.db.query('SELECT state FROM fast_decision_task_states WHERE task_id = ?').get(taskId);
    if (value === null || value === undefined) return undefined;
    return textOf(rowOf(value), 'state');
  }

  setTaskState(
    taskId: string,
    state: FastDecisionLifecycleState,
    input: { updatedBy: string; reason?: string; now?: number },
  ): void {
    if (!getFastDecisionTask(taskId)) throw new Error(`Unknown fast-decision task: ${taskId}`);
    const now = input.now ?? Date.now();
    if (!isLifecycleState(state) || input.updatedBy !== 'owner' || !Number.isSafeInteger(now) || now <= 0 ||
        (input.reason !== undefined && !['owner_opt_in', 'owner_disabled', 'verified_promotion'].includes(input.reason))) {
      throw new Error('Invalid owner lifecycle metadata');
    }
    this.db.prepare(`
      INSERT INTO fast_decision_task_states (task_id, state, updated_by, reason, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(task_id) DO UPDATE SET state = excluded.state, updated_by = excluded.updated_by,
        reason = excluded.reason, updated_at = excluded.updated_at
    `).run(taskId, state, input.updatedBy, input.reason ?? null, now);
  }
}
