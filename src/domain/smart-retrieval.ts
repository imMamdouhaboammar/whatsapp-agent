import { defaultArabicNormalizer } from './arabic-normalizer';
import type { ContextDomain, ContextFindOptions, ContextLevel, ContextTierEngine, ContextTierHit } from './context-tier-engine';

const TOKEN_RE = /[\w\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]+/g;
function tokenizeBilingual(text: string): string[] {
  return defaultArabicNormalizer.normalize(text.toLowerCase()).match(TOKEN_RE) ?? [];
}

export interface SmartSearchOptions extends ContextFindOptions {
  multiQuery?: boolean;
  diversityMMR?: boolean;
  domainDiversity?: boolean;
  fanOutK?: number;
  rrfK?: number;
  mmrLambda?: number;
}

export interface SmartSearchResult {
  query: string;
  expandedQueries: string[];
  hits: Array<ContextTierHit & { rrfScore: number; mmrScore: number }>;
  totalCandidates: number;
}

const BILINGUAL_SYNONYMS: ReadonlyArray<readonly string[]> = [
  ['سعر', 'اسعار', 'بكام', 'تكلفه', 'price', 'pricing', 'cost', 'quote'],
  ['مشكله', 'عطل', 'شكوي', 'دعم', 'مساعده', 'issue', 'problem', 'support', 'error', 'bug'],
  ['توصيل', 'شحن', 'ميعاد', 'موعد', 'تسليم', 'delivery', 'shipping', 'eta', 'deadline'],
  ['دفع', 'فاتوره', 'حساب', 'تحويل', 'payment', 'invoice', 'billing', 'refund'],
  ['فريق', 'مهمه', 'تاسك', 'توزيع', 'متابعه', 'team', 'task', 'assign', 'followup', 'conflict'],
  ['حجز', 'طلب', 'اوردر', 'اشتراك', 'order', 'booking', 'subscription', 'plan'],
];

function buildTokenSet(text: string): Set<string> {
  return new Set(tokenizeBilingual(text));
}

export function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const token of a) {
    if (b.has(token)) intersection++;
  }
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

/**
 * Deterministic, zero-LLM bilingual query expansion (max 3 variants).
 */
export function expandBilingualQueries(query: string): string[] {
  const trimmed = query.trim();
  if (!trimmed) return [];
  const variants: string[] = [trimmed];
  const normalized = defaultArabicNormalizer.normalize(trimmed.toLowerCase());
  const tokens = new Set(tokenizeBilingual(normalized));

  const matchedSynonyms: string[] = [];
  for (const group of BILINGUAL_SYNONYMS) {
    if (group.some((term) => tokens.has(defaultArabicNormalizer.normalize(term)))) {
      for (const term of group) {
        if (!tokens.has(defaultArabicNormalizer.normalize(term))) {
          matchedSynonyms.push(term);
        }
      }
    }
  }

  if (matchedSynonyms.length > 0) {
    variants.push(`${trimmed} ${matchedSynonyms.slice(0, 3).join(' ')}`);
  }
  if (normalized !== trimmed.toLowerCase()) {
    variants.push(normalized);
  }
  return variants.slice(0, 3);
}

/**
 * Reciprocal Rank Fusion (RRF) across ranked candidate lists.
 */
export function reciprocalRankFusion(
  lists: ContextTierHit[][],
  rrfK = 60
): Array<ContextTierHit & { rrfScore: number }> {
  const byUri = new Map<string, { hit: ContextTierHit; rrfScore: number }>();

  for (const list of lists) {
    for (let rank = 0; rank < list.length; rank++) {
      const hit = list[rank];
      if (!hit) continue;
      const contrib = 1 / (rrfK + rank + 1);
      const existing = byUri.get(hit.uri);
      if (!existing) {
        byUri.set(hit.uri, { hit, rrfScore: contrib });
      } else {
        existing.rrfScore += contrib;
        if (hit.score > existing.hit.score) {
          existing.hit = hit;
        }
      }
    }
  }

  const fusedHits: Array<ContextTierHit & { rrfScore: number }> = [];
  for (const entry of byUri.values()) {
    fusedHits.push(Object.assign({}, entry.hit, { rrfScore: Number(entry.rrfScore.toFixed(6)) }));
  }
  return fusedHits.toSorted((a, b) => b.rrfScore - a.rrfScore || b.score - a.score);
}

/**
 * Maximal Marginal Relevance (MMR) diversity re-ranking using token-Jaccard.
 */
export function mmrRerank<T extends ContextTierHit & { rrfScore: number }>(
  candidates: T[],
  lambda = 0.7,
  limit = 6
): Array<T & { mmrScore: number }> {
  if (candidates.length === 0 || limit <= 0) return [];
  const maxRrf = Math.max(...candidates.map((c) => c.rrfScore), 1e-9);
  const tokenCache = new Map<string, Set<string>>();
  for (const c of candidates) {
    tokenCache.set(c.uri, buildTokenSet(`${c.abstractL0} ${c.overviewL1 ?? ''}`));
  }

  const selected: Array<T & { mmrScore: number }> = [];
  const remaining = [...candidates];

  while (selected.length < limit && remaining.length > 0) {
    let bestIdx = 0;
    let bestScore = -Infinity;

    for (let i = 0; i < remaining.length; i++) {
      const cand = remaining[i];
      if (!cand) continue;
      const normRel = cand.rrfScore / maxRrf;
      let maxSim = 0;
      const candTokens = tokenCache.get(cand.uri) ?? new Set<string>();
      for (const picked of selected) {
        const sim = jaccardSimilarity(candTokens, tokenCache.get(picked.uri) ?? new Set<string>());
        if (sim > maxSim) maxSim = sim;
      }
      const mmr = lambda * normRel - (1 - lambda) * maxSim;
      if (mmr > bestScore) {
        bestScore = mmr;
        bestIdx = i;
      }
    }

    const [chosen] = remaining.splice(bestIdx, 1);
    if (chosen) selected.push({ ...chosen, mmrScore: Number(bestScore.toFixed(6)) });
  }

  return selected;
}

/**
 * Domain round-robin interleaving so one domain does not crowd out all others.
 */
export function domainRoundRobin<T extends { domain: ContextDomain }>(items: T[], limit: number): T[] {
  if (items.length <= 1 || limit <= 0) return items.slice(0, limit);
  const buckets = new Map<ContextDomain, T[]>();
  for (const item of items) {
    const list = buckets.get(item.domain) ?? [];
    list.push(item);
    buckets.set(item.domain, list);
  }

  const result: T[] = [];
  const queues = [...buckets.values()];
  while (result.length < limit && queues.some((q) => q.length > 0)) {
    for (const queue of queues) {
      if (result.length >= limit) break;
      const next = queue.shift();
      if (next) result.push(next);
    }
  }
  return result;
}

/**
 * SmartRetrievalEngine (Ruflo ADR-090 inspired)
 * Combines bilingual query expansion, RRF fusion, MMR diversity, and domain round-robin
 * over ContextTierEngine.
 */
export class SmartRetrievalEngine {
  constructor(private readonly tierEngine: ContextTierEngine) {}

  async search(options: SmartSearchOptions): Promise<SmartSearchResult> {
    const limit = Math.max(1, Math.min(25, options.limit ?? 6));
    const fanOutK = Math.max(limit, Math.min(40, options.fanOutK ?? limit * 3));
    const level: ContextLevel = options.level ?? 0;
    const expandedQueries = options.multiQuery === false
      ? [options.query.trim()].filter(Boolean)
      : expandBilingualQueries(options.query);

    if (expandedQueries.length === 0) {
      return { query: options.query, expandedQueries: [], hits: [], totalCandidates: 0 };
    }

    const lists = await Promise.all(
      expandedQueries.map((q) =>
        this.tierEngine.find({
          brandId: options.brandId,
          chatId: options.chatId,
          query: q,
          domains: options.domains,
          level,
          limit: fanOutK,
          eventsTimeDecayProtection: options.eventsTimeDecayProtection,
          now: options.now,
        })
      )
    );

    const fused = reciprocalRankFusion(lists, options.rrfK ?? 60);
    const mmrPoolSize = options.domainDiversity === false ? limit : Math.min(fused.length, limit * 2);
    let ranked: Array<ContextTierHit & { rrfScore: number; mmrScore: number }>;
    if (options.diversityMMR === false) {
      ranked = [];
      for (const item of fused.slice(0, mmrPoolSize)) {
        ranked.push(Object.assign({}, item, { mmrScore: item.rrfScore }));
      }
    } else {
      ranked = mmrRerank(fused, options.mmrLambda ?? 0.7, mmrPoolSize);
    }

    const finalHits = options.domainDiversity === false
      ? ranked.slice(0, limit)
      : domainRoundRobin(ranked, limit);

    return {
      query: options.query,
      expandedQueries,
      hits: finalHits,
      totalCandidates: fused.length,
    };
  }
}
