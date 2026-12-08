import type { Hono } from 'hono';
import {
  FounderInputError,
  analyzeUnitEconomics,
  runSensitivityScenarios,
  type UnitEconomicsInput,
} from '../founder/unit-economics';
import { analyzeVanWestendorp, type PriceResponse } from '../founder/van-westendorp';
import { simulateBuyerPanel, type CustomerProfile } from '../founder/buyer-panel';
import { computeOfferVerdict, scoreValueEquation, type ValueEquationInput } from '../founder/verdict';

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return Object.fromEntries(Object.entries(value));
  }
  return {};
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseCostItems(value: unknown): UnitEconomicsInput['variable'] {
  if (!Array.isArray(value)) return undefined;
  const items: NonNullable<UnitEconomicsInput['variable']> = [];
  for (const item of value) {
    if (isObjectRecord(item) && typeof item.label === 'string' && typeof item.cost === 'number') {
      items.push({ label: item.label, cost: item.cost });
    }
  }
  return items;
}

function parseUnitEconomicsInput(value: unknown): UnitEconomicsInput | undefined {
  if (!isObjectRecord(value)) return undefined;
  if (typeof value.business !== 'string' || typeof value.unit !== 'string' || typeof value.price !== 'number') {
    throw new FounderInputError('business, unit, and numeric price are required');
  }
  return {
    business: value.business,
    unit: value.unit,
    price: value.price,
    variable: parseCostItems(value.variable),
    fixedMonthly: parseCostItems(value.fixedMonthly),
    startup: parseCostItems(value.startup),
    daysPerMonth: typeof value.daysPerMonth === 'number' ? value.daysPerMonth : undefined,
    capacityPerDay: typeof value.capacityPerDay === 'number' ? value.capacityPerDay : undefined,
    planPerDay: typeof value.planPerDay === 'number' ? value.planPerDay : undefined,
    rampPerDay: Array.isArray(value.rampPerDay)
      ? value.rampPerDay.filter((n): n is number => typeof n === 'number')
      : undefined,
  };
}

function parsePriceResponses(value: unknown): PriceResponse[] {
  if (!Array.isArray(value)) return [];
  const out: PriceResponse[] = [];
  for (const item of value) {
    if (
      isObjectRecord(item) &&
      typeof item.tooCheap === 'number' &&
      typeof item.cheap === 'number' &&
      typeof item.expensive === 'number' &&
      typeof item.tooExpensive === 'number'
    ) {
      out.push({
        tooCheap: item.tooCheap,
        cheap: item.cheap,
        expensive: item.expensive,
        tooExpensive: item.tooExpensive,
      });
    }
  }
  return out;
}

function parseCustomerProfile(value: unknown): CustomerProfile {
  if (!isObjectRecord(value) || typeof value.business !== 'string' || typeof value.target !== 'string') {
    throw new FounderInputError('customer profile with business and target is required');
  }
  const ageRange: [number, number] | undefined =
    Array.isArray(value.ageRange) &&
    value.ageRange.length === 2 &&
    typeof value.ageRange[0] === 'number' &&
    typeof value.ageRange[1] === 'number'
      ? [value.ageRange[0], value.ageRange[1]]
      : undefined;
  const segments: CustomerProfile['segments'] = Array.isArray(value.segments)
    ? value.segments.flatMap((s) => {
        if (!isObjectRecord(s) || typeof s.name !== 'string' || typeof s.share !== 'number') return [];
        const income: [number, number] =
          Array.isArray(s.income) && s.income.length === 2 && typeof s.income[0] === 'number' && typeof s.income[1] === 'number'
            ? [s.income[0], s.income[1]]
            : [0, 0];
        return [{ name: s.name, share: s.share, income }];
      })
    : [];
  const behaviours: CustomerProfile['behaviours'] = Array.isArray(value.behaviours)
    ? value.behaviours.flatMap((b) =>
        isObjectRecord(b) && typeof b.name === 'string' && typeof b.share === 'number'
          ? [{ name: b.name, share: b.share, how: typeof b.how === 'string' ? b.how : undefined }]
          : [],
      )
    : [];
  const objections = Array.isArray(value.objections)
    ? value.objections.filter((o): o is string => typeof o === 'string')
    : [];
  const habits = Array.isArray(value.habits)
    ? value.habits.filter((h): h is string => typeof h === 'string')
    : undefined;
  return {
    business: value.business,
    target: value.target,
    ageRange,
    segments,
    behaviours,
    objections,
    habits,
  };
}

function parseValueEquationInput(value: unknown): ValueEquationInput | null {
  if (!isObjectRecord(value)) return null;
  if (
    typeof value.dreamOutcome !== 'number' ||
    typeof value.perceivedLikelihood !== 'number' ||
    typeof value.timeToResult !== 'number' ||
    typeof value.effortAndSacrifice !== 'number'
  ) {
    throw new FounderInputError('valueEquation requires numeric dreamOutcome, perceivedLikelihood, timeToResult, and effortAndSacrifice');
  }
  return {
    dreamOutcome: value.dreamOutcome,
    perceivedLikelihood: value.perceivedLikelihood,
    timeToResult: value.timeToResult,
    effortAndSacrifice: value.effortAndSacrifice,
  };
}

function handleFounderError(err: unknown): { status: 400 | 500; error: string } {
  if (err instanceof FounderInputError) {
    return { status: 400, error: err.message };
  }
  return {
    status: 500,
    error: err instanceof Error ? err.message : 'Founder calculation failed',
  };
}

/**
 * Registers clean-room Offer & Economics Lab endpoints:
 * - POST /api/founder/unit-economics
 * - POST /api/founder/van-westendorp
 * - POST /api/founder/panel/simulate
 * - POST /api/founder/verdict
 */
export function registerFounderRoutes(app: Hono): void {
  app.post('/api/founder/unit-economics', async (c) => {
    try {
      const raw: unknown = await c.req.json().catch(() => null);
      const spec = parseUnitEconomicsInput(raw);
      if (!spec) {
        return c.json({ error: 'JSON object body required' }, 400);
      }
      const analysis = analyzeUnitEconomics(spec);
      const sensitivity = runSensitivityScenarios(spec);
      return c.json({ analysis, sensitivity });
    } catch (err) {
      const { status, error } = handleFounderError(err);
      return c.json({ error }, status);
    }
  });

  app.post('/api/founder/van-westendorp', async (c) => {
    try {
      const body = asRecord(await c.req.json().catch(() => ({})));
      const responses = parsePriceResponses(body.responses);
      const currentPrice = typeof body.currentPrice === 'number' ? body.currentPrice : undefined;
      const result = analyzeVanWestendorp(responses, currentPrice);
      return c.json(result);
    } catch (err) {
      const { status, error } = handleFounderError(err);
      return c.json({ error }, status);
    }
  });

  app.post('/api/founder/panel/simulate', async (c) => {
    try {
      const body = asRecord(await c.req.json().catch(() => ({})));
      const customer = parseCustomerProfile(body.customer);
      const pitch = typeof body.pitch === 'string' ? body.pitch : '';
      const currentPrice = typeof body.currentPrice === 'number' ? body.currentPrice : undefined;
      const count = typeof body.count === 'number' ? body.count : 20;
      const seed = typeof body.seed === 'number' ? body.seed : 7;

      const simulation = await simulateBuyerPanel({
        customer,
        pitch,
        currentPrice,
        count,
        seed,
      });

      const unitEconomics = parseUnitEconomicsInput(body.unitEconomics);
      const verdict = computeOfferVerdict({
        unitEconomics,
        panelBuyRate: simulation.tally.buyRate,
        panelAnswered: simulation.tally.answered,
      });

      return c.json({
        tally: simulation.tally,
        pricing: simulation.pricing,
        verdict,
      });
    } catch (err) {
      const { status, error } = handleFounderError(err);
      return c.json({ error }, status);
    }
  });

  app.post('/api/founder/verdict', async (c) => {
    try {
      const body = asRecord(await c.req.json().catch(() => ({})));
      const unitEconomics = parseUnitEconomicsInput(body.unitEconomics);
      const panelBuyRate = typeof body.panelBuyRate === 'number' ? body.panelBuyRate : undefined;
      const panelAnswered = typeof body.panelAnswered === 'number' ? body.panelAnswered : undefined;
      const minBuyRate = typeof body.minBuyRate === 'number' ? body.minBuyRate : undefined;

      const verdict = computeOfferVerdict({
        unitEconomics,
        panelBuyRate,
        panelAnswered,
        minBuyRate,
      });

      const eqInput = parseValueEquationInput(body.valueEquation);
      const valueEquation = eqInput ? scoreValueEquation(eqInput) : null;

      return c.json({ ...verdict, valueEquation });
    } catch (err) {
      const { status, error } = handleFounderError(err);
      return c.json({ error }, status);
    }
  });
}
