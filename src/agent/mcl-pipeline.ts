import { createHash, randomUUID } from 'node:crypto';
import type { ActorKind } from './agent-context';
import { describeError, logEvent } from '../observability/safe-log';

export type AspectChangeType = 'UPSERT' | 'PATCH' | 'SOFT_DELETE' | 'RESTORE';

export interface AuditStamp {
  actorId: string;
  actorKind: ActorKind;
  runId: string;
  sourceMessageId?: string;
  timestamp: number;
}

export interface MetadataChangeLogEvent<T = Record<string, unknown>> {
  eventId: string;
  urn: string;
  brandId: string;
  aspectName: string;
  changeType: AspectChangeType;
  previousHash?: string;
  nextHash: string;
  previousPayload?: T;
  nextPayload?: T;
  version: number;
  audit: AuditStamp;
  timestamp: number;
}

export type MclFilter<T = Record<string, unknown>> = (event: MetadataChangeLogEvent<T>) => boolean;
export type MclTransformer<T = Record<string, unknown>> = (
  event: MetadataChangeLogEvent<T>
) => MetadataChangeLogEvent<T> | null;
export type MclActionHandler<T = Record<string, unknown>> = (
  event: MetadataChangeLogEvent<T>
) => Promise<void> | void;

export interface DeadLetterEntry<T = Record<string, unknown>> {
  event: MetadataChangeLogEvent<T>;
  pipelineName: string;
  error: string;
  attempts: number;
  failedAt: number;
}

export interface ActionPipelineOptions<T = Record<string, unknown>> {
  name: string;
  filters?: MclFilter<T>[];
  transforms?: MclTransformer<T>[];
  action: MclActionHandler<T>;
  retryCount?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  maxDlqSize?: number;
}

export interface PipelineStats {
  received: number;
  filtered: number;
  succeeded: number;
  failed: number;
  retried: number;
}

function computeJitteredBackoffMs(attempt: number, baseMs: number, maxMs: number): number {
  const exp = Math.min(maxMs, baseMs * Math.pow(2, attempt));
  return Math.floor(Math.random() * exp);
}

export class ActionPipeline<T = Record<string, unknown>> {
  readonly name: string;
  private readonly filters: MclFilter<T>[];
  private readonly transforms: MclTransformer<T>[];
  private readonly action: MclActionHandler<T>;
  private readonly retryCount: number;
  private readonly baseBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly maxDlqSize: number;
  private readonly dlq: DeadLetterEntry<T>[] = [];
  private readonly stats: PipelineStats = {
    received: 0,
    filtered: 0,
    succeeded: 0,
    failed: 0,
    retried: 0
  };

  constructor(options: ActionPipelineOptions<T>) {
    this.name = options.name;
    this.filters = options.filters ?? [];
    this.transforms = options.transforms ?? [];
    this.action = options.action;
    this.retryCount = Math.max(0, options.retryCount ?? 2);
    this.baseBackoffMs = Math.max(5, options.baseBackoffMs ?? 25);
    this.maxBackoffMs = Math.max(this.baseBackoffMs, options.maxBackoffMs ?? 1000);
    this.maxDlqSize = Math.max(10, options.maxDlqSize ?? 200);
  }

  async process(event: MetadataChangeLogEvent<T>): Promise<boolean> {
    this.stats.received += 1;

    for (const filter of this.filters) {
      if (!filter(event)) {
        this.stats.filtered += 1;
        return true;
      }
    }

    let current: MetadataChangeLogEvent<T> | null = event;
    for (const transform of this.transforms) {
      current = transform(current);
      if (!current) {
        this.stats.filtered += 1;
        return true;
      }
    }

    let lastError = '';
    for (let attempt = 0; attempt <= this.retryCount; attempt++) {
      if (attempt > 0) {
        this.stats.retried += 1;
        const delayMs = computeJitteredBackoffMs(attempt - 1, this.baseBackoffMs, this.maxBackoffMs);
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
      try {
        await this.action(current);
        this.stats.succeeded += 1;
        return true;
      } catch (err: unknown) {
        lastError = describeError(err);
      }
    }

    this.stats.failed += 1;
    this.pushDlq({
      event: current,
      pipelineName: this.name,
      error: lastError,
      attempts: this.retryCount + 1,
      failedAt: Date.now()
    });
    logEvent('warn', 'mcl_pipeline_dlq', {
      pipeline: this.name,
      aspect: current.aspectName,
      error: lastError
    });
    return false;
  }

  private pushDlq(entry: DeadLetterEntry<T>): void {
    if (this.dlq.length >= this.maxDlqSize) {
      this.dlq.shift();
    }
    this.dlq.push(entry);
  }

  async replayDlq(): Promise<{ replayed: number; succeeded: number }> {
    const pending = this.dlq.splice(0, this.dlq.length);
    let succeeded = 0;
    for (const entry of pending) {
      if (await this.process(entry.event)) {
        succeeded += 1;
      }
    }
    return { replayed: pending.length, succeeded };
  }

  getDeadLetters(): DeadLetterEntry<T>[] {
    return [...this.dlq];
  }

  getStats(): PipelineStats {
    return { ...this.stats };
  }
}

export class MetadataChangeLogBus {
  private readonly pipelines = new Map<string, ActionPipeline<Record<string, unknown>>>();

  registerPipeline(pipeline: ActionPipeline<Record<string, unknown>>): void {
    this.pipelines.set(pipeline.name, pipeline);
  }

  unregisterPipeline(name: string): boolean {
    return this.pipelines.delete(name);
  }

  async emit(event: MetadataChangeLogEvent): Promise<void> {
    if (this.pipelines.size === 0) return;
    await Promise.allSettled(
      Array.from(this.pipelines.values()).map((pipeline) => pipeline.process(event))
    );
  }

  getPipeline(name: string): ActionPipeline<Record<string, unknown>> | undefined {
    return this.pipelines.get(name);
  }
}

export interface IngestionCheckpoint {
  pipelineName: string;
  scopeKey: string;
  stateHash: string;
  lastRunId: string;
  updatedAt: number;
}

/**
 * Stateful ingestion checkpoint store (DataHub Stateful Ingestion pattern).
 * Eliminates redundant loop runs when a scope's stateHash is unchanged.
 */
export class StatefulCheckpointStore {
  private readonly checkpoints = new Map<string, IngestionCheckpoint>();
  private readonly maxEntries: number;

  constructor(maxEntries = 2000) {
    this.maxEntries = Math.max(50, maxEntries);
  }

  private key(pipelineName: string, scopeKey: string): string {
    return `${pipelineName}::${scopeKey}`;
  }

  static hashState(payload: unknown): string {
    return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  }

  hasChanged(pipelineName: string, scopeKey: string, nextHash: string): boolean {
    const existing = this.checkpoints.get(this.key(pipelineName, scopeKey));
    return !existing || existing.stateHash !== nextHash;
  }

  commit(pipelineName: string, scopeKey: string, stateHash: string, runId = randomUUID()): IngestionCheckpoint {
    const k = this.key(pipelineName, scopeKey);
    if (this.checkpoints.has(k)) {
      this.checkpoints.delete(k);
    } else if (this.checkpoints.size >= this.maxEntries) {
      const oldest = this.checkpoints.keys().next().value;
      if (oldest !== undefined) this.checkpoints.delete(oldest);
    }
    const checkpoint: IngestionCheckpoint = {
      pipelineName,
      scopeKey,
      stateHash,
      lastRunId: runId,
      updatedAt: Date.now()
    };
    this.checkpoints.set(k, checkpoint);
    return checkpoint;
  }

  get(pipelineName: string, scopeKey: string): IngestionCheckpoint | undefined {
    return this.checkpoints.get(this.key(pipelineName, scopeKey));
  }
}
