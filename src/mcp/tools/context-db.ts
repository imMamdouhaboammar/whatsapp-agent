import { ContextTierEngine, type ContextDomain, type ContextLevel } from '../../domain/context-tier-engine';
import type { MemoryScope } from '../../domain/enterprise-memory';
import { planRetrievalIntent } from '../../ai/retrieval-intent-planner';
import {
  type McpToolDefinition,
  optionalBoolean,
  optionalNumber,
  optionalString,
  requiredString,
  resolveBrandId,
} from '../tool-registry';

function isContextDomain(value: unknown): value is ContextDomain {
  return value === 'memory' || value === 'dossier' || value === 'fold' || value === 'experience';
}

export const contextDbTools: McpToolDefinition[] = [
  {
    name: 'whatsapp_context_find',
    description: 'Search tiered WhatsApp context (memories, folds, experiences) with category-aware time-decay and hotness scoring.',
    readOnly: true,
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search query (Arabic or English)' },
        chatId: { type: 'string', description: 'Optional contact JID for contact-scoped memories/folds' },
        brandId: { type: 'string', description: 'Brand ID (default: default)' },
        domains: { type: 'array', items: { type: 'string' }, description: 'Subset of memory, dossier, fold, experience' },
        level: { type: 'number', description: 'Tier level: 0=L0 abstract, 1=L1 overview, 2=L2 full detail' },
        limit: { type: 'number', description: 'Max results (1-25, default: 6)' },
        eventsTimeDecayProtection: { type: 'boolean', description: 'Apply half-life decay to temporal events (default: true)' },
      },
      required: ['query'],
    },
    handler: async (args, ctx) => {
      const query = requiredString(args.query, 'query').trim();
      if (!query) throw new Error('query must be non-empty');
      const brandId = resolveBrandId(args.brandId);
      const chatId = optionalString(args.chatId, 'chatId')?.trim();
      const rawLevel = optionalNumber(args.level, 'level');
      const level: ContextLevel = rawLevel === 2 ? 2 : rawLevel === 1 ? 1 : 0;
      const limit = optionalNumber(args.limit, 'limit') ?? 6;
      const eventsTimeDecayProtection = optionalBoolean(args.eventsTimeDecayProtection, 'eventsTimeDecayProtection') ?? true;
      const domains = Array.isArray(args.domains)
        ? args.domains.filter(isContextDomain)
        : undefined;

      const engine = new ContextTierEngine({
        memoryStore: ctx.memoryStore,
        experienceLedger: ctx.memoryStore.getExperienceLedger(),
      });
      const hits = await engine.find({
        brandId,
        chatId,
        query,
        domains,
        level,
        limit,
        eventsTimeDecayProtection,
      });
      return { brandId, total: hits.length, hits };
    },
  },
  {
    name: 'whatsapp_context_inspect',
    description: 'Load L0 abstract, L1 overview, or L2 full detail for a ctx:// virtual context URI.',
    readOnly: true,
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        uri: { type: 'string', description: 'Virtual context URI (ctx://...)' },
        level: { type: 'number', description: '0=abstract, 1=overview, 2=full read (default: 1)' },
      },
      required: ['uri'],
    },
    handler: async (args, ctx) => {
      const uri = requiredString(args.uri, 'uri').trim();
      const rawLevel = optionalNumber(args.level, 'level');
      const level: ContextLevel = rawLevel === 2 ? 2 : rawLevel === 0 ? 0 : 1;
      const engine = new ContextTierEngine({
        memoryStore: ctx.memoryStore,
        experienceLedger: ctx.memoryStore.getExperienceLedger(),
      });
      const content =
        level === 0 ? engine.abstract(uri) : level === 1 ? engine.overview(uri) : engine.read(uri);
      return { uri, level, found: content !== null, content };
    },
  },
  {
    name: 'whatsapp_plan_retrieval',
    description: 'Run the zero-LLM Turn Intent & Retrieval Planner on a WhatsApp message to inspect whether retrieval triggers and which typed queries are planned.',
    readOnly: true,
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        messageText: { type: 'string', description: 'Inbound WhatsApp message text' },
        hasQuotedReply: { type: 'boolean', description: 'Whether the message quotes a previous message' },
      },
      required: ['messageText'],
    },
    handler: async (args) => {
      const messageText = requiredString(args.messageText, 'messageText');
      const hasQuotedReply = optionalBoolean(args.hasQuotedReply, 'hasQuotedReply') ?? false;
      return planRetrievalIntent(messageText, { hasQuotedReply });
    },
  },
  {
    name: 'whatsapp_experience_recall',
    description: 'Recall proven past Agent Evolution cases/experiences weighted by empirical outcome success rate.',
    readOnly: true,
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Situation or customer query' },
        intent: { type: 'string', description: 'Optional intent filter' },
        brandId: { type: 'string', description: 'Brand ID (default: default)' },
        limit: { type: 'number', description: 'Max results (default: 5)' },
      },
      required: ['query'],
    },
    handler: async (args, ctx) => {
      const query = requiredString(args.query, 'query').trim();
      const brandId = resolveBrandId(args.brandId);
      const intent = optionalString(args.intent, 'intent')?.trim();
      const limit = optionalNumber(args.limit, 'limit') ?? 5;
      const ledger = ctx.memoryStore.getExperienceLedger();
      const items = ledger.recallExperiences({ brandId, query, intent, limit });
      return { brandId, total: items.length, items };
    },
  },
  {
    name: 'whatsapp_experience_stats',
    description: 'Get linked trajectories and 5-outcome distribution (success/partial/failed/escalated/corrected) for an experience URI.',
    readOnly: true,
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        experienceUri: { type: 'string', description: 'Experience ctx:// URI' },
        brandId: { type: 'string', description: 'Brand ID (default: default)' },
        limit: { type: 'number', description: 'Trajectory page size (default: 20)' },
      },
      required: ['experienceUri'],
    },
    handler: async (args, ctx) => {
      const experienceUri = requiredString(args.experienceUri, 'experienceUri').trim();
      const brandId = resolveBrandId(args.brandId);
      const limit = optionalNumber(args.limit, 'limit') ?? 20;
      const ledger = ctx.memoryStore.getExperienceLedger();
      const distribution = ledger.getOutcomeDistribution(experienceUri);
      const trajectories = ledger.listTrajectoriesByExperience(experienceUri, { brandId, limit });
      return {
        experienceUri,
        found: distribution !== null,
        distribution,
        trajectories,
      };
    },
  },
  {
    name: 'whatsapp_memory_history',
    description: 'Read immutable provenance audit history (ADD/UPDATE/DELETE) for enterprise memories in a scope.',
    readOnly: true,
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        scopeId: { type: 'string', description: 'Target scope ID (e.g. contact JID or agent ID)' },
        scope: { type: 'string', description: 'contact | chat | agent | brand (default: contact)' },
        memoryId: { type: 'string', description: 'Optional specific memory UUID' },
        brandId: { type: 'string', description: 'Brand ID (default: default)' },
        limit: { type: 'number', description: 'Max events (default: 50)' },
      },
      required: ['scopeId'],
    },
    handler: async (args, ctx) => {
      const scopeId = requiredString(args.scopeId, 'scopeId').trim();
      const rawScope = optionalString(args.scope, 'scope');
      const scope: MemoryScope =
        rawScope === 'chat' || rawScope === 'agent' || rawScope === 'brand' ? rawScope : 'contact';
      const brandId = resolveBrandId(args.brandId);
      const memoryId = optionalString(args.memoryId, 'memoryId')?.trim();
      const limit = optionalNumber(args.limit, 'limit') ?? 50;
      const events = ctx.memoryStore.getEnterpriseMemoryHistory({ brandId, scope, scopeId, memoryId, limit });
      return { total: events.length, events };
    },
  },
  {
    name: 'whatsapp_memory_search_federated',
    description: 'Federated multi-scope hybrid retrieval with salience decay across contact, chat, agent, and brand scopes.',
    readOnly: true,
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search query (Arabic or English)' },
        targets: {
          type: 'array',
          description: 'List of { scope, scopeId, weight? } targets within the brand',
          items: { type: 'object' },
        },
        brandId: { type: 'string', description: 'Brand ID (default: default)' },
        limit: { type: 'number', description: 'Max results (default: 10)' },
      },
      required: ['query', 'targets'],
    },
    handler: async (args, ctx) => {
      const query = requiredString(args.query, 'query').trim();
      if (!Array.isArray(args.targets) || args.targets.length === 0) {
        throw new Error('targets must be a non-empty array');
      }
      const brandId = resolveBrandId(args.brandId);
      const limit = optionalNumber(args.limit, 'limit') ?? 10;
      const targets = args.targets.map((item: unknown) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
          throw new Error('Each target must be an object');
        }
        const scopeId = requiredString('scopeId' in item ? item.scopeId : undefined, 'target.scopeId').trim();
        const rawScope = 'scope' in item && typeof item.scope === 'string' ? item.scope : 'contact';
        const scope: MemoryScope =
          rawScope === 'chat' || rawScope === 'agent' || rawScope === 'brand' ? rawScope : 'contact';
        const weight = 'weight' in item && typeof item.weight === 'number' && Number.isFinite(item.weight) ? item.weight : undefined;
        return { scope, scopeId, weight };
      });
      const results = await ctx.memoryStore.searchEnterpriseMemoryFederated({ brandId, targets, query, limit });
      return { total: results.length, results };
    },
  },
];
