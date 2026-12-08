import {
  analyzeUnitEconomics,
  type UnitEconomicsAnalysis,
  type UnitEconomicsInput,
} from './unit-economics';

export type VerdictStatus = 'Profitable' | 'Not yet' | 'Incomplete';

export interface VerdictCheck {
  code: 'unit_contribution' | 'year1_profit' | 'capacity_fit' | 'panel_buy_rate';
  passed: boolean;
  message: string;
}

export interface VerdictInput {
  unitEconomics?: UnitEconomicsInput;
  panelBuyRate?: number;
  panelAnswered?: number;
  minBuyRate?: number;
}

export interface OfferVerdict {
  verdict: VerdictStatus;
  checks: VerdictCheck[];
  analysis: UnitEconomicsAnalysis | null;
}

export interface ValueEquationInput {
  dreamOutcome: number;
  perceivedLikelihood: number;
  timeToResult: number;
  effortAndSacrifice: number;
}

export interface ValueEquationScore {
  ratio: number;
  normalizedScore: number;
}

/**
 * Computes a deterministic Go/No-Go launch verdict from unit economics,
 * capacity constraints, and simulated buyer panel buy rate.
 */
export function computeOfferVerdict(input: VerdictInput): OfferVerdict {
  const checks: VerdictCheck[] = [];
  let analysis: UnitEconomicsAnalysis | null = null;

  if (input.unitEconomics) {
    analysis = analyzeUnitEconomics(input.unitEconomics);
    const u = analysis.unit;
    const c = analysis.contribution;
    checks.push({
      code: 'unit_contribution',
      passed: c > 0,
      message: c > 0
        ? `Each ${u} earns $${c.toFixed(2)} before fixed costs (${Math.round(analysis.contributionPct * 100)}% contribution).`
        : `Each ${u} loses $${Math.abs(c).toFixed(2)} before fixed costs.`,
    });

    const y1 = analysis.year1Profit;
    checks.push({
      code: 'year1_profit',
      passed: y1 > 0,
      message: y1 > 0
        ? `Year 1 operating profit: $${Math.round(y1).toLocaleString('en-US')}.`
        : `Year 1 operating loss: $${Math.round(Math.abs(y1)).toLocaleString('en-US')}.`,
    });

    if (analysis.capacityPerDay !== null) {
      const be = analysis.breakEvenPerDay;
      const fits = be !== null && be <= analysis.capacityPerDay;
      checks.push({
        code: 'capacity_fit',
        passed: fits,
        message: be === null
          ? `Break-even is never reached against a capacity of ${analysis.capacityPerDay} ${u}s/day.`
          : `Break-even is ${Math.ceil(be)} ${u}s/day against a capacity of ${analysis.capacityPerDay}.`,
      });
    }
  }

  if (typeof input.panelBuyRate === 'number' && Number.isFinite(input.panelBuyRate)) {
    const minBuyRate = input.minBuyRate ?? 0.25;
    const answered = input.panelAnswered ?? 0;
    const passed = input.panelBuyRate >= minBuyRate;
    checks.push({
      code: 'panel_buy_rate',
      passed,
      message: `${Math.round(input.panelBuyRate * 100)}% of ${answered || 'panel'} simulated buyers buy (bar is ${Math.round(minBuyRate * 100)}%).`,
    });
  }

  let verdict: VerdictStatus;
  if (!analysis) {
    verdict = 'Incomplete';
  } else if (checks.every((c) => c.passed)) {
    verdict = 'Profitable';
  } else {
    verdict = 'Not yet';
  }

  return { verdict, checks, analysis };
}

/**
 * Scores an offer using the Value Equation:
 * (Dream Outcome * Perceived Likelihood) / (Time Delay * Effort & Sacrifice).
 */
export function scoreValueEquation(input: ValueEquationInput): ValueEquationScore {
  const outcome = Math.min(10, Math.max(1, input.dreamOutcome));
  const likelihood = Math.min(10, Math.max(1, input.perceivedLikelihood));
  const time = Math.min(10, Math.max(1, input.timeToResult));
  const effort = Math.min(10, Math.max(1, input.effortAndSacrifice));

  const ratio = (outcome * likelihood) / (time * effort);
  // Ratio ranges from 1/100 (0.01) to 100/1 (100); log-scale to 0..100 for UI readability
  const normalizedScore = Math.round(((Math.log10(ratio) + 2) / 4) * 100);
  return { ratio, normalizedScore };
}
