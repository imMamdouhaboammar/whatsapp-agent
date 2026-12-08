import type { ToolRegistry } from './tools';
import { ContextTierEngine, type ContextDomain, type ContextLevel } from '../domain/context-tier-engine';
import type { MemoryStore } from '../domain/memory-store';
import type { MemoryScope } from '../domain/enterprise-memory';
import type { TrajectoryOutcome } from '../domain/experience-ledger';

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isContextDomain(value: unknown): value is ContextDomain {
  return value === 'memory' || value === 'dossier' || value === 'fold' || value === 'experience';
}

function isTrajectoryOutcome(value: unknown): value is TrajectoryOutcome {
  return (
    value === 'success' ||
    value === 'partial' ||
    value === 'failed' ||
    value === 'escalated' ||
    value === 'corrected'
  );
}

/**
 * Registers OpenViking-inspired tiered context navigation (L0/L1/L2) and
 * agent-evolution experience tools in ToolRegistry.
 */
export function registerContextHarnessTools(
  registry: ToolRegistry,
  brandId: string,
  deps: {
    memoryStore: MemoryStore;
    onExplicitRead?: (uri: string) => void;
  }
): void {
  const experienceLedger = deps.memoryStore.getExperienceLedger();
  const tierEngine = new ContextTierEngine({
    memoryStore: deps.memoryStore,
    experienceLedger,
    onExplicitRead: deps.onExplicitRead,
  });

  registry.register(brandId, {
    name: 'context.find',
    kind: 'read',
    scope: 'context:read',
    description: 'Search tiered context (memories, folds, experiences) with time-decay and hotness scoring, returning L0 abstracts and ctx:// URIs.',
    parameters: {
      type: 'OBJECT',
      properties: {
        query: { type: 'STRING' },
        chatId: { type: 'STRING' },
        domains: { type: 'ARRAY', items: { type: 'STRING' } },
        level: { type: 'INTEGER' },
        limit: { type: 'INTEGER' },
      },
      required: ['query'],
    },
    validate: (v): v is { query: string; chatId?: string; domains?: ContextDomain[]; level?: ContextLevel; limit?: number } =>
      isRecord(v) && typeof v.query === 'string' && v.query.trim().length > 0,
    execute: async (input) => {
      const domains = Array.isArray(input.domains)
        ? input.domains.filter(isContextDomain)
        : undefined;
      const level: ContextLevel = input.level === 2 ? 2 : input.level === 1 ? 1 : 0;
      const hits = await tierEngine.find({
        brandId,
        chatId: typeof input.chatId === 'string' ? input.chatId : undefined,
        query: input.query,
        domains,
        level,
        limit: typeof input.limit === 'number' ? input.limit : 6,
      });
      return { total: hits.length, hits };
    },
  });

  registry.register(brandId, {
    name: 'context.abstract',
    kind: 'read',
    scope: 'context:read',
    description: 'Read L0 1-line abstract for a ctx:// URI.',
    parameters: {
      type: 'OBJECT',
      properties: { uri: { type: 'STRING' } },
      required: ['uri'],
    },
    validate: (v): v is { uri: string } => isRecord(v) && typeof v.uri === 'string' && v.uri.startsWith('ctx://'),
    execute: async ({ uri }) => ({ uri, level: 0, content: tierEngine.abstract(uri) }),
  });

  registry.register(brandId, {
    name: 'context.overview',
    kind: 'read',
    scope: 'context:read',
    description: 'Read L1 structured overview for a ctx:// URI.',
    parameters: {
      type: 'OBJECT',
      properties: { uri: { type: 'STRING' } },
      required: ['uri'],
    },
    validate: (v): v is { uri: string } => isRecord(v) && typeof v.uri === 'string' && v.uri.startsWith('ctx://'),
    execute: async ({ uri }) => ({ uri, level: 1, content: tierEngine.overview(uri) }),
  });

  registry.register(brandId, {
    name: 'context.read',
    kind: 'read',
    scope: 'context:read',
    description: 'Read L2 full detail for a ctx:// URI and record explicit read attribution.',
    parameters: {
      type: 'OBJECT',
      properties: { uri: { type: 'STRING' } },
      required: ['uri'],
    },
    validate: (v): v is { uri: string } => isRecord(v) && typeof v.uri === 'string' && v.uri.startsWith('ctx://'),
    execute: async ({ uri }) => ({ uri, level: 2, content: tierEngine.read(uri) }),
  });

  registry.register(brandId, {
    name: 'experience.recall',
    kind: 'read',
    scope: 'experience:read',
    description: 'Recall proven past resolution experiences weighted by empirical outcome success rate.',
    parameters: {
      type: 'OBJECT',
      properties: {
        query: { type: 'STRING' },
        intent: { type: 'STRING' },
        limit: { type: 'INTEGER' },
      },
      required: ['query'],
    },
    validate: (v): v is { query: string; intent?: string; limit?: number } =>
      isRecord(v) && typeof v.query === 'string' && v.query.trim().length > 0,
    execute: async (input) => {
      const items = experienceLedger.recallExperiences({
        brandId,
        query: input.query,
        intent: typeof input.intent === 'string' ? input.intent : undefined,
        limit: typeof input.limit === 'number' ? input.limit : 5,
      });
      return { total: items.length, items };
    },
  });

  registry.register(brandId, {
    name: 'experience.record_outcome',
    kind: 'write',
    scope: 'experience:write',
    description: 'Record a turn execution trajectory and attribute its outcome to explicitly read experience URIs.',
    parameters: {
      type: 'OBJECT',
      properties: {
        chatId: { type: 'STRING' },
        taskSignature: { type: 'STRING' },
        intent: { type: 'STRING' },
        outcome: { type: 'STRING' },
        explicitReadUris: { type: 'ARRAY', items: { type: 'STRING' } },
        notes: { type: 'STRING' },
      },
      required: ['chatId', 'taskSignature', 'intent', 'outcome'],
    },
    validate: (v): v is {
      chatId: string;
      taskSignature: string;
      intent: string;
      outcome: TrajectoryOutcome;
      explicitReadUris?: string[];
      notes?: string;
    } =>
      isRecord(v) &&
      typeof v.chatId === 'string' &&
      v.chatId.trim().length > 0 &&
      typeof v.taskSignature === 'string' &&
      v.taskSignature.trim().length > 0 &&
      typeof v.intent === 'string' &&
      isTrajectoryOutcome(v.outcome),
    execute: async (input) => {
      const record = experienceLedger.recordTrajectory({
        brandId,
        chatId: input.chatId,
        taskSignature: input.taskSignature,
        intent: input.intent,
        outcome: input.outcome,
        explicitReadUris: Array.isArray(input.explicitReadUris)
          ? input.explicitReadUris.filter((u): u is string => typeof u === 'string')
          : [],
        notes: typeof input.notes === 'string' ? input.notes : undefined,
      });
      return { recorded: true, trajectory: record };
    },
  });

  registry.register(brandId, {
    name: 'context.memory_history',
    kind: 'read',
    scope: 'context:read',
    description: 'Read immutable provenance audit history (ADD/UPDATE/DELETE) for enterprise memories in a scope.',
    parameters: {
      type: 'OBJECT',
      properties: {
        scope: { type: 'STRING' },
        scopeId: { type: 'STRING' },
        memoryId: { type: 'STRING' },
        limit: { type: 'INTEGER' },
      },
      required: ['scopeId'],
    },
    validate: (v): v is { scope?: MemoryScope; scopeId: string; memoryId?: string; limit?: number } =>
      isRecord(v) && typeof v.scopeId === 'string' && v.scopeId.trim().length > 0,
    execute: async (input) => {
      const scope: MemoryScope =
        input.scope === 'chat' || input.scope === 'agent' || input.scope === 'brand' ? input.scope : 'contact';
      const events = deps.memoryStore.getEnterpriseMemoryHistory({
        brandId,
        scope,
        scopeId: input.scopeId.trim(),
        memoryId: typeof input.memoryId === 'string' ? input.memoryId.trim() : undefined,
        limit: typeof input.limit === 'number' ? input.limit : 50,
      });
      return { total: events.length, events };
    },
  });

  registry.register(brandId, {
    name: 'context.memory_search_federated',
    kind: 'read',
    scope: 'context:read',
    description: 'Search across multiple memory scopes (contact, chat, agent, brand) within the same brand using salience-weighted RRF.',
    parameters: {
      type: 'OBJECT',
      properties: {
        query: { type: 'STRING' },
        targets: {
          type: 'ARRAY',
          items: {
            type: 'OBJECT',
            properties: {
              scope: { type: 'STRING' },
              scopeId: { type: 'STRING' },
              weight: { type: 'NUMBER' },
            },
            required: ['scopeId'],
          },
        },
        limit: { type: 'INTEGER' },
      },
      required: ['query', 'targets'],
    },
    validate: (v): v is { query: string; targets: Array<{ scope: MemoryScope; scopeId: string; weight?: number }>; limit?: number } =>
      isRecord(v) &&
      typeof v.query === 'string' &&
      v.query.trim().length > 0 &&
      Array.isArray(v.targets) &&
      v.targets.length > 0 &&
      v.targets.every((t) => isRecord(t) && typeof t.scopeId === 'string' && t.scopeId.trim().length > 0),
    execute: async (input) => {
      const results = await deps.memoryStore.searchEnterpriseMemoryFederated({
        brandId,
        targets: input.targets.map((t) => ({
          scope: t.scope === 'chat' || t.scope === 'agent' || t.scope === 'brand' ? t.scope : 'contact',
          scopeId: t.scopeId.trim(),
          weight: typeof t.weight === 'number' ? t.weight : undefined,
        })),
        query: input.query.trim(),
        limit: typeof input.limit === 'number' ? input.limit : 10,
      });
      return { total: results.length, results };
    },
  });
}
