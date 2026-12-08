const MAX_USAGE_RECORDS = 10_000;

const MODEL_PRICE_PER_1M_MICRO_USD: Readonly<Record<string, { input: number; output: number }>> = {
  'gemini-2.5-flash': { input: 150_000, output: 600_000 },
  'gemini-2.5-pro': { input: 1_250_000, output: 10_000_000 },
  'gemini-2.0-flash': { input: 100_000, output: 400_000 },
  'gpt-4o-mini': { input: 150_000, output: 600_000 },
  'gpt-4o': { input: 2_500_000, output: 10_000_000 },
  'claude-3-7-sonnet': { input: 3_000_000, output: 15_000_000 },
  'llama-3.3-70b-versatile': { input: 590_000, output: 790_000 },
  'rules-v1': { input: 0, output: 0 },
};

const DEFAULT_RATE = { input: 200_000, output: 800_000 };

export interface AiUsageRecord {
  id: string;
  accountId: string;
  provider: string;
  model: string;
  promptTokens: number;
  completionTokens: number;
  costMicroUsd: number;
  createdAt: number;
}

export interface AiUsageSummary {
  totalRequests: number;
  totalPromptTokens: number;
  totalCompletionTokens: number;
  totalMicroUsd: number;
  totalUsd: string;
  byModel: Record<string, { requests: number; microUsd: number }>;
}

/**
 * Bounded micro-USD token and cost ledger with per-account budget enforcement.
 */
export class AiUsageLedger {
  private readonly records: AiUsageRecord[] = [];
  private readonly maxRecords: number;

  constructor(maxRecords: number = MAX_USAGE_RECORDS) {
    this.maxRecords = Math.max(10, maxRecords);
  }

  calculateMicroUsd(model: string, promptTokens: number, completionTokens: number): number {
    const safePrompt = Math.max(0, Number.isFinite(promptTokens) ? promptTokens : 0);
    const safeCompletion = Math.max(0, Number.isFinite(completionTokens) ? completionTokens : 0);
    const rate = MODEL_PRICE_PER_1M_MICRO_USD[model] ?? DEFAULT_RATE;
    const inCost = (safePrompt / 1_000_000) * rate.input;
    const outCost = (safeCompletion / 1_000_000) * rate.output;
    return Math.round(inCost + outCost);
  }

  record(
    input: {
      accountId: string;
      provider: string;
      model: string;
      promptTokens: number;
      completionTokens: number;
    },
    now: number = Date.now(),
  ): AiUsageRecord {
    const promptTokens = Math.max(0, Math.round(input.promptTokens));
    const completionTokens = Math.max(0, Math.round(input.completionTokens));
    const costMicroUsd = this.calculateMicroUsd(input.model, promptTokens, completionTokens);
    const rec: AiUsageRecord = {
      id: `use_${crypto.randomUUID().slice(0, 8)}`,
      accountId: input.accountId,
      provider: input.provider,
      model: input.model,
      promptTokens,
      completionTokens,
      costMicroUsd,
      createdAt: now,
    };
    if (this.records.length >= this.maxRecords) {
      this.records.shift();
    }
    this.records.push(rec);
    return rec;
  }

  getAccountSpendMicroUsd(accountId: string): number {
    let total = 0;
    for (const r of this.records) {
      if (r.accountId === accountId) {
        total += r.costMicroUsd;
      }
    }
    return total;
  }

  canAfford(accountId: string, budgetMicroUsd: number): boolean {
    if (!Number.isFinite(budgetMicroUsd) || budgetMicroUsd <= 0) return true;
    return this.getAccountSpendMicroUsd(accountId) < budgetMicroUsd;
  }

  summary(accountId?: string): AiUsageSummary {
    const filtered = accountId
      ? this.records.filter((r) => r.accountId === accountId)
      : this.records;

    let totalPromptTokens = 0;
    let totalCompletionTokens = 0;
    let totalMicroUsd = 0;
    const byModel: Record<string, { requests: number; microUsd: number }> = {};

    for (const r of filtered) {
      totalPromptTokens += r.promptTokens;
      totalCompletionTokens += r.completionTokens;
      totalMicroUsd += r.costMicroUsd;
      const bucket = byModel[r.model] ?? { requests: 0, microUsd: 0 };
      bucket.requests += 1;
      bucket.microUsd += r.costMicroUsd;
      byModel[r.model] = bucket;
    }

    return {
      totalRequests: filtered.length,
      totalPromptTokens,
      totalCompletionTokens,
      totalMicroUsd,
      totalUsd: (totalMicroUsd / 1_000_000).toFixed(6),
      byModel,
    };
  }

  listRecent(limit: number = 50, accountId?: string): AiUsageRecord[] {
    const safeLimit = Math.min(200, Math.max(1, Math.floor(limit)));
    const filtered = accountId
      ? this.records.filter((r) => r.accountId === accountId)
      : this.records;
    return filtered.slice(-safeLimit).toReversed();
  }
}
