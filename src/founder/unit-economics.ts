/**
 * Deterministic unit economics and sensitivity engine for offer & broadcast validation.
 * Every derived metric traces directly to explicit caller inputs without guessing.
 */

export class FounderInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FounderInputError';
  }
}

export interface CostLineItem {
  label: string;
  cost: number;
}

export interface UnitEconomicsInput {
  business: string;
  unit: string;
  price: number;
  variable?: CostLineItem[];
  fixedMonthly?: CostLineItem[];
  startup?: CostLineItem[];
  daysPerMonth?: number;
  capacityPerDay?: number;
  planPerDay?: number;
  rampPerDay?: number[];
}

export interface MonthlyProjection {
  month: number;
  perDay: number;
  units: number;
  revenue: number;
  variable: number;
  fixed: number;
  profit: number;
  cumulative: number;
}

export interface UnitEconomicsAnalysis {
  business: string;
  unit: string;
  price: number;
  variablePerUnit: number;
  contribution: number;
  contributionPct: number;
  fixedMonthly: number;
  startup: number;
  planPerDay: number;
  marginAtPlan: number | null;
  breakEvenPerDay: number | null;
  capacityPerDay: number | null;
  year1Revenue: number;
  year1Profit: number;
  year1AfterStartup: number;
  paybackMonth: number | null;
  cashNeeded: number;
  months: MonthlyProjection[];
  flags: string[];
}

export interface SensitivityScenario {
  label: string;
  analysis: UnitEconomicsAnalysis;
}

function sumCostItems(items: CostLineItem[] | undefined, field: string): number {
  if (!items) return 0;
  let total = 0;
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!item || typeof item.cost !== 'number' || !Number.isFinite(item.cost) || item.cost < 0) {
      throw new FounderInputError(`${field}[${i}].cost must be a non-negative finite number`);
    }
    total += item.cost;
  }
  return total;
}

function resolveRamp(spec: UnitEconomicsInput, volumeMultiplier: number): { plan: number; ramp: number[] } {
  const hasPlan = typeof spec.planPerDay === 'number' && Number.isFinite(spec.planPerDay) && spec.planPerDay > 0;
  const hasRamp = Array.isArray(spec.rampPerDay) && spec.rampPerDay.length > 0;

  if (!hasPlan && !hasRamp) {
    throw new FounderInputError("provide 'planPerDay' or 'rampPerDay' (12 monthly numbers)");
  }

  let ramp: number[];
  if (hasRamp && spec.rampPerDay) {
    if (spec.rampPerDay.length !== 12) {
      throw new FounderInputError(`'rampPerDay' requires 12 numbers (got ${spec.rampPerDay.length})`);
    }
    ramp = spec.rampPerDay.map((v, idx) => {
      if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) {
        throw new FounderInputError(`rampPerDay[${idx}] must be a non-negative finite number`);
      }
      return v * volumeMultiplier;
    });
  } else {
    const basePlan = (spec.planPerDay ?? 0) * volumeMultiplier;
    ramp = Array.from({ length: 12 }, () => basePlan);
  }

  const plan = hasPlan ? (spec.planPerDay ?? 0) * volumeMultiplier : (ramp[11] ?? 0);
  return { plan, ramp };
}

/**
 * Computes contribution margin, break-even daily volume, 12-month projection,
 * payback month, cash needed, and operational red flags.
 */
export function analyzeUnitEconomics(
  spec: UnitEconomicsInput,
  overrides?: { price?: number; volumeMultiplier?: number },
): UnitEconomicsAnalysis {
  const price = overrides?.price ?? spec.price;
  if (typeof price !== 'number' || !Number.isFinite(price) || price <= 0) {
    throw new FounderInputError('price must be a finite number above zero');
  }

  const days = spec.daysPerMonth ?? 30;
  if (!Number.isFinite(days) || days <= 0) {
    throw new FounderInputError('daysPerMonth must be above zero');
  }

  const volumeMultiplier = overrides?.volumeMultiplier ?? 1;
  if (!Number.isFinite(volumeMultiplier) || volumeMultiplier <= 0) {
    throw new FounderInputError('volumeMultiplier must be above zero');
  }

  const variablePerUnit = sumCostItems(spec.variable, 'variable');
  const fixedMonthly = sumCostItems(spec.fixedMonthly, 'fixedMonthly');
  const startup = sumCostItems(spec.startup, 'startup');
  const { plan, ramp } = resolveRamp(spec, volumeMultiplier);

  const contribution = price - variablePerUnit;
  const contributionPct = contribution / price;
  const breakEvenPerDay = contribution <= 0 ? null : fixedMonthly / (contribution * days);
  const planUnitsMonth = plan * days;
  const marginAtPlan = planUnitsMonth > 0 ? (contribution - fixedMonthly / planUnitsMonth) / price : null;

  const months: MonthlyProjection[] = [];
  let cumulative = -startup;
  let lowestCumulative = -startup;
  let paybackMonth: number | null = null;

  for (let i = 0; i < ramp.length; i++) {
    const perDay = ramp[i] ?? 0;
    const units = perDay * days;
    const revenue = units * price;
    const variableCost = units * variablePerUnit;
    const profit = revenue - variableCost - fixedMonthly;
    cumulative += profit;
    if (cumulative < lowestCumulative) lowestCumulative = cumulative;
    if (paybackMonth === null && cumulative >= 0) {
      paybackMonth = i + 1;
    }
    months.push({
      month: i + 1,
      perDay,
      units,
      revenue,
      variable: variableCost,
      fixed: fixedMonthly,
      profit,
      cumulative,
    });
  }

  const year1Revenue = months.reduce((acc, m) => acc + m.revenue, 0);
  const year1Profit = months.reduce((acc, m) => acc + m.profit, 0);
  const cashNeeded = -lowestCumulative;
  const capacity = typeof spec.capacityPerDay === 'number' && Number.isFinite(spec.capacityPerDay)
    ? spec.capacityPerDay
    : null;

  const unitLabel = spec.unit?.trim() || 'unit';
  const flags: string[] = [];
  if (contribution <= 0) {
    flags.push(`Each ${unitLabel} loses money before fixed costs: price is below variable cost.`);
  }
  if (capacity !== null && breakEvenPerDay !== null && breakEvenPerDay > capacity) {
    flags.push(`Break-even needs ${Math.ceil(breakEvenPerDay)} ${unitLabel}s/day but capacity is ${capacity}.`);
  }
  if (capacity !== null && plan > capacity) {
    flags.push(`Planned volume (${Math.round(plan)}/day) exceeds capacity (${capacity}).`);
  }
  if (year1Profit < 0) {
    flags.push(`Year 1 loses $${Math.round(Math.abs(year1Profit)).toLocaleString('en-US')} on operations.`);
  }
  if (paybackMonth === null) {
    flags.push('Startup spend is not earned back within Year 1.');
  }

  return {
    business: spec.business?.trim() || 'Offer',
    unit: unitLabel,
    price,
    variablePerUnit,
    contribution,
    contributionPct,
    fixedMonthly,
    startup,
    planPerDay: plan,
    marginAtPlan,
    breakEvenPerDay,
    capacityPerDay: capacity,
    year1Revenue,
    year1Profit,
    year1AfterStartup: year1Profit - startup,
    paybackMonth,
    cashNeeded,
    months,
    flags,
  };
}

/**
 * Evaluates Base plan plus three standard downside shocks:
 * Price -10%, Volume -20%, and Unit costs +15%.
 */
export function runSensitivityScenarios(spec: UnitEconomicsInput): SensitivityScenario[] {
  const base = analyzeUnitEconomics(spec);
  const priceDown = analyzeUnitEconomics(spec, { price: base.price * 0.9 });
  const volumeDown = analyzeUnitEconomics(spec, { volumeMultiplier: 0.8 });
  const costUpSpec: UnitEconomicsInput = {
    ...spec,
    variable: (spec.variable ?? []).map((item) => ({
      label: item.label,
      cost: item.cost * 1.15,
    })),
  };
  const costUp = analyzeUnitEconomics(costUpSpec);

  return [
    { label: 'Base plan', analysis: base },
    { label: 'Price -10%', analysis: priceDown },
    { label: 'Volume -20%', analysis: volumeDown },
    { label: 'Unit costs +15%', analysis: costUp },
  ];
}
