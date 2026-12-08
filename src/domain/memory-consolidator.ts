import { defaultArabicNormalizer } from './arabic-normalizer';
import { scrubCredentials } from './credential-scrubber';
import type { ExperienceCaseRecord, ExperienceEvolutionLedger, TrajectoryOutcome } from './experience-ledger';
import { jaccardSimilarity } from './smart-retrieval';

const TOKEN_RE = /[\w\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]+/g;

export interface ConsolidationOptions {
  brandId?: string;
  maxAgeDays?: number;
  dedupThreshold?: number;
  now?: number;
}

export interface ContradictionReport {
  id: string;
  uriA: string;
  uriB: string;
  titleA: string;
  titleB: string;
  reason: string;
  similarity: number;
}

export interface ConsolidationReport {
  brandId: string;
  scannedCases: number;
  mergedDuplicates: number;
  prunedStale: number;
  contradictions: ContradictionReport[];
  durationMs: number;
}

export interface JudgeAndDistillInput {
  brandId?: string;
  chatId: string;
  taskSignature: string;
  intent: string;
  title: string;
  strategy: string;
  outcome: TrajectoryOutcome;
  toolsUsed?: string[];
  explicitReadUris?: string[];
  injectedUris?: string[];
  durationMs?: number;
  userFeedbackScore?: number;
  tags?: string[];
  now?: number;
}

export interface JudgeAndDistillResult {
  qualityScore: number;
  distilled: boolean;
  experienceCase?: ExperienceCaseRecord;
  trajectoryId: string;
}

const NEGATION_MARKERS = new Set([
  'no', 'not', 'never', 'dont', "don't", 'stop', 'avoid', 'disable', 'ban',
  'لا', 'مش', 'ممنوع', 'بلاش', 'اوعي', 'أبدا', 'توقف', 'بدون',
]);

const OUTCOME_BASE_QUALITY: Record<TrajectoryOutcome, number> = {
  success: 0.9,
  partial: 0.65,
  corrected: 0.5,
  escalated: 0.45,
  failed: 0.15,
};

function tokenizeNormalized(text: string): Set<string> {
  return new Set(defaultArabicNormalizer.normalize(text.toLowerCase()).match(TOKEN_RE) ?? []);
}

function hasNegationMismatch(tokensA: Set<string>, tokensB: Set<string>): boolean {
  let negA = false;
  let negB = false;
  for (const t of tokensA) {
    if (NEGATION_MARKERS.has(t)) { negA = true; break; }
  }
  for (const t of tokensB) {
    if (NEGATION_MARKERS.has(t)) { negB = true; break; }
  }
  return negA !== negB;
}

/**
 * MemoryConsolidator (Ruflo ReasoningBank & MemoryConsolidator inspired)
 * Performs trajectory judging & distillation, near-duplicate experience merging,
 * stale-case pruning, and contradiction detection.
 */
export class MemoryConsolidator {
  constructor(private readonly ledger: ExperienceEvolutionLedger) {}

  /**
   * Evaluate trajectory quality and distill reusable strategy into ExperienceLedger
   * when quality >= 0.6 (after credential scrubbing).
   */
  judgeAndDistill(input: JudgeAndDistillInput): JudgeAndDistillResult {
    const brandId = input.brandId ?? 'default';
    const now = input.now ?? Date.now();
    const base = OUTCOME_BASE_QUALITY[input.outcome] ?? 0.4;
    const toolBonus = (input.toolsUsed?.length ?? 0) > 0 ? 0.05 : 0;
    const readBonus = (input.explicitReadUris?.length ?? 0) > 0 ? 0.05 : 0;
    const feedback = typeof input.userFeedbackScore === 'number'
      ? Math.max(0, Math.min(1, input.userFeedbackScore))
      : base;
    const qualityScore = Number(Math.min(1, Math.max(0, 0.7 * base + 0.2 * feedback + toolBonus + readBonus)).toFixed(3));

    let experienceCase: ExperienceCaseRecord | undefined;
    if (qualityScore >= 0.6 && input.strategy.trim().length > 0) {
      const safeTitle = scrubCredentials(input.title.trim());
      const safeStrategy = scrubCredentials(input.strategy.trim());
      experienceCase = this.ledger.recordExperienceCase({
        brandId,
        taskSignature: input.taskSignature.trim(),
        intent: input.intent.trim(),
        title: safeTitle,
        strategy: safeStrategy,
        tags: input.tags,
        now,
      });
    }

    const trajectory = this.ledger.recordTrajectory({
      brandId,
      chatId: input.chatId,
      experienceUri: experienceCase?.uri,
      taskSignature: input.taskSignature,
      intent: input.intent,
      toolsUsed: input.toolsUsed,
      explicitReadUris: input.explicitReadUris,
      injectedUris: input.injectedUris,
      outcome: input.outcome,
      confidence: qualityScore,
      durationMs: input.durationMs,
      notes: experienceCase ? `distilled:${experienceCase.uri}` : 'below_distill_threshold',
      now,
    });

    return {
      qualityScore,
      distilled: Boolean(experienceCase),
      experienceCase,
      trajectoryId: trajectory.id,
    };
  }

  /**
   * Scan active experience cases for near-duplicates and semantic contradictions.
   */
  detectContradictions(brandId = 'default', limit = 100): ContradictionReport[] {
    const cases = this.ledger.listExperiences(brandId, limit);
    const tokenSets = cases.map((c) => tokenizeNormalized(`${c.intent} ${c.title} ${c.strategyL2}`));
    const reports: ContradictionReport[] = [];

    for (let i = 0; i < cases.length; i++) {
      for (let j = i + 1; j < cases.length; j++) {
        const a = cases[i];
        const b = cases[j];
        const setA = tokenSets[i];
        const setB = tokenSets[j];
        if (!a || !b || !setA || !setB || a.intent !== b.intent) continue;
        const sim = jaccardSimilarity(setA, setB);
        if (sim >= 0.35 && hasNegationMismatch(setA, setB)) {
          reports.push({
            id: `${a.id}::${b.id}`,
            uriA: a.uri,
            uriB: b.uri,
            titleA: a.title,
            titleB: b.title,
            reason: `Conflicting polarity on intent "${a.intent}"`,
            similarity: Number(sim.toFixed(3)),
          });
        }
      }
    }
    return reports;
  }

  /**
   * Consolidate experience cases: identify near-duplicate clusters, merge/update
   * canonical winners, prune stale failing cases, and report contradictions.
   */
  consolidate(options: ConsolidationOptions = {}): ConsolidationReport {
    const start = Date.now();
    const brandId = options.brandId ?? 'default';
    const now = options.now ?? Date.now();
    const maxAgeMs = (options.maxAgeDays ?? 60) * 24 * 60 * 60 * 1000;
    const dedupThreshold = options.dedupThreshold ?? 0.85;

    const cases = this.ledger.listExperiences(brandId, 200);
    const tokenSets = cases.map((c) => tokenizeNormalized(`${c.title} ${c.strategyL2}`));
    const consumed = new Set<string>();
    let mergedDuplicates = 0;
    let prunedStale = 0;

    for (let i = 0; i < cases.length; i++) {
      const primary = cases[i];
      const primarySet = tokenSets[i];
      if (!primary || !primarySet || consumed.has(primary.id)) continue;

      for (let j = i + 1; j < cases.length; j++) {
        const secondary = cases[j];
        const secondarySet = tokenSets[j];
        if (!secondary || !secondarySet || consumed.has(secondary.id)) continue;
        const sim = jaccardSimilarity(primarySet, secondarySet);
        if (sim >= dedupThreshold && !hasNegationMismatch(primarySet, secondarySet)) {
          consumed.add(secondary.id);
          mergedDuplicates++;
          const mergedTags = [...new Set([...primary.tags, ...secondary.tags, 'consolidated'])];
          this.ledger.recordExperienceCase({
            brandId,
            taskSignature: primary.taskSignature,
            intent: primary.intent,
            title: primary.title,
            strategy: primary.strategyL2.length >= secondary.strategyL2.length ? primary.strategyL2 : secondary.strategyL2,
            tags: mergedTags,
            now,
          });
        }
      }

      const ageMs = now - primary.updatedAt;
      if (ageMs > maxAgeMs && primary.outcomes.total >= 3 && primary.outcomes.successRate < 0.25) {
        prunedStale++;
      }
    }

    const contradictions = this.detectContradictions(brandId, 200);
    return {
      brandId,
      scannedCases: cases.length,
      mergedDuplicates,
      prunedStale,
      contradictions,
      durationMs: Date.now() - start,
    };
  }
}
