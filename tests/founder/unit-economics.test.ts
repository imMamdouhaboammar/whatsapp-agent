import { describe, expect, test } from 'bun:test';
import {
  FounderInputError,
  analyzeUnitEconomics,
  runSensitivityScenarios,
  type UnitEconomicsInput,
} from '../../src/founder/unit-economics';

const SAMPLE_SPEC: UnitEconomicsInput = {
  business: 'Matcha Cafe Express',
  unit: 'cup',
  price: 6.5,
  variable: [
    { label: 'Matcha & milk', cost: 1.15 },
    { label: 'Cup & lid', cost: 0.35 },
    { label: 'Card fee', cost: 0.24 },
  ],
  fixedMonthly: [
    { label: 'Rent', cost: 14000 },
    { label: 'Staff', cost: 11000 },
    { label: 'Software & WhatsApp API', cost: 1500 },
  ],
  startup: [
    { label: 'Espresso & whisk bar', cost: 18000 },
    { label: 'Signage & launch promo', cost: 7280 },
  ],
  daysPerMonth: 30,
  capacityPerDay: 450,
  planPerDay: 383,
  rampPerDay: [160, 210, 250, 290, 320, 350, 383, 383, 383, 383, 383, 383],
};

describe('analyzeUnitEconomics', () => {
  test('computes contribution, break-even, year 1 profit, payback, and cash needed accurately', () => {
    const res = analyzeUnitEconomics(SAMPLE_SPEC);
    expect(res.variablePerUnit).toBeCloseTo(1.74, 4);
    expect(res.contribution).toBeCloseTo(4.76, 4);
    expect(res.contributionPct).toBeCloseTo(4.76 / 6.5, 4);
    // fixed = 26500; 26500 / (4.76 * 30) = 185.5742...
    expect(res.breakEvenPerDay).toBeCloseTo(26500 / (4.76 * 30), 2);
    expect(res.months).toHaveLength(12);
    expect(res.year1Profit).toBeGreaterThan(0);
    expect(res.paybackMonth).toBeGreaterThanOrEqual(1);
    expect(res.paybackMonth).toBeLessThanOrEqual(12);
    expect(res.cashNeeded).toBeGreaterThanOrEqual(25280);
    expect(res.flags).toHaveLength(0);
  });

  test('flags negative contribution and infinite break-even when price <= variable cost', () => {
    const res = analyzeUnitEconomics({
      ...SAMPLE_SPEC,
      price: 1.5,
    });
    expect(res.contribution).toBeLessThan(0);
    expect(res.breakEvenPerDay).toBeNull();
    expect(res.flags.some((f) => f.includes('loses money'))).toBe(true);
  });

  test('flags break-even exceeding capacity', () => {
    const res = analyzeUnitEconomics({
      ...SAMPLE_SPEC,
      capacityPerDay: 120,
      planPerDay: 100,
      rampPerDay: Array(12).fill(100),
    });
    expect(res.flags.some((f) => f.includes('capacity'))).toBe(true);
  });

  test('throws FounderInputError on missing price or invalid ramp length', () => {
    expect(() =>
      analyzeUnitEconomics({ ...SAMPLE_SPEC, price: 0 }),
    ).toThrow(FounderInputError);

    expect(() =>
      analyzeUnitEconomics({ ...SAMPLE_SPEC, rampPerDay: [100, 200] }),
    ).toThrow(FounderInputError);
  });

  test('runSensitivityScenarios returns Base, Price -10%, Volume -20%, and Unit costs +15%', () => {
    const scenarios = runSensitivityScenarios(SAMPLE_SPEC);
    expect(scenarios.map((s) => s.label)).toEqual([
      'Base plan',
      'Price -10%',
      'Volume -20%',
      'Unit costs +15%',
    ]);
    const baseProfit = scenarios[0]?.analysis.year1Profit;
    if (baseProfit === undefined) throw new Error('Missing base scenario');
    expect(scenarios[1]?.analysis.year1Profit).toBeLessThan(baseProfit);
    expect(scenarios[2]?.analysis.year1Profit).toBeLessThan(baseProfit);
    expect(scenarios[3]?.analysis.year1Profit).toBeLessThan(baseProfit);
  });
});
