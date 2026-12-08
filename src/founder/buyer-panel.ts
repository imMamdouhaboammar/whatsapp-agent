import { FounderInputError } from './unit-economics';
import { analyzeVanWestendorp, type PriceResponse, type VanWestendorpResult } from './van-westendorp';

export type BuyerReasonCode =
  | 'price'
  | 'habit'
  | 'need'
  | 'trust'
  | 'quality'
  | 'convenience'
  | 'timing'
  | 'values'
  | 'other';

export interface CustomerSegment {
  name: string;
  share: number;
  income: [number, number];
}

export interface CustomerBehaviour {
  name: string;
  share: number;
  how?: string;
}

export interface CustomerProfile {
  business: string;
  target: string;
  ageRange?: [number, number];
  segments: CustomerSegment[];
  behaviours: CustomerBehaviour[];
  objections: string[];
  habits?: string[];
}

export interface BuyerPersona {
  id: string;
  name: string;
  age: number;
  segment: string;
  income: number;
  behaviour: string;
  behaviourHow: string;
  objection: string;
  habit: string;
}

export interface BuyerAnswer {
  id: string;
  buys: boolean;
  purchasesFirstMonth: number;
  reasonCode: BuyerReasonCode;
  reason: string;
  objection: string;
  wouldChangeMyMind: string;
  priceTooCheap: number;
  priceCheap: number;
  priceExpensive: number;
  priceTooExpensive: number;
}

export interface GroupBreakdown {
  name: string;
  answered: number;
  buys: number;
  buyRate: number;
}

export interface PanelTally {
  totalPersonas: number;
  answered: number;
  missing: number;
  buys: number;
  passes: number;
  buyRate: number;
  bySegment: GroupBreakdown[];
  byBehaviour: GroupBreakdown[];
  topPassReasons: Array<{ code: BuyerReasonCode; count: number; sampleQuotes: string[] }>;
  topFlipTriggers: Array<{ trigger: string; count: number }>;
  answers: BuyerAnswer[];
}

export interface PanelSimulationResult {
  personas: BuyerPersona[];
  tally: PanelTally;
  pricing: VanWestendorpResult | null;
}

const FIRST_NAMES = [
  'Maya', 'Jordan', 'Priya', 'Marcus', 'Sofia', 'Ethan', 'Aisha', 'Liam',
  'Chloe', 'Daniel', 'Nadia', 'Owen', 'Grace', 'Ravi', 'Emma', 'Kenji',
  'Zoe', 'Luca', 'Hana', 'Noah', 'Fatima', 'Caleb', 'Isla', 'Mateo',
  'Leah', 'Omar', 'Ava', 'Theo', 'Mei', 'Jonah', 'Sara', 'Diego',
];

function createSeededRng(seed: number): () => number {
  let state = (seed >>> 0) || 1;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffleInPlace<T>(items: T[], rng: () => number): T[] {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const a = items[i];
    const b = items[j];
    if (a !== undefined && b !== undefined) {
      items[i] = b;
      items[j] = a;
    }
  }
  return items;
}

function allocateQuotas(items: readonly { share: number }[], totalCount: number): number[] {
  const sumShare = items.reduce((acc, item) => acc + Math.max(0, item.share), 0) || 1;
  const raw = items.map((item) => (totalCount * Math.max(0, item.share)) / sumShare);
  const counts = raw.map((val) => Math.floor(val));
  const remainders = raw
    .map((val, idx) => ({ idx, rem: val - (counts[idx] ?? 0) }))
    .toSorted((a, b) => b.rem - a.rem);

  const missing = totalCount - counts.reduce((acc, c) => acc + c, 0);
  for (let i = 0; i < missing; i++) {
    const remItem = remainders[i];
    if (remItem) {
      counts[remItem.idx] = (counts[remItem.idx] ?? 0) + 1;
    }
  }
  return counts;
}

function validateCustomerProfile(customer: CustomerProfile): void {
  if (!customer.business?.trim() || !customer.target?.trim()) {
    throw new FounderInputError('customer profile requires non-empty business and target');
  }
  if (!Array.isArray(customer.segments) || customer.segments.length === 0) {
    throw new FounderInputError('customer profile requires at least one segment');
  }
  for (const s of customer.segments) {
    if (!s.name?.trim() || !Array.isArray(s.income) || s.income.length !== 2) {
      throw new FounderInputError('each segment requires a name and [low, high] income');
    }
  }
  if (!Array.isArray(customer.behaviours) || customer.behaviours.length === 0) {
    throw new FounderInputError('customer profile requires at least one behaviour');
  }
  if (!Array.isArray(customer.objections) || customer.objections.length === 0) {
    throw new FounderInputError('customer profile requires at least one objection');
  }
}

/**
 * Deals deterministic buyer persona cards from a target customer profile.
 */
export function dealBuyerPersonas(
  customer: CustomerProfile,
  count = 20,
  seed = 7,
): BuyerPersona[] {
  validateCustomerProfile(customer);
  if (!Number.isInteger(count) || count < 1 || count > 200) {
    throw new FounderInputError('panel count must be an integer between 1 and 200');
  }

  const rng = createSeededRng(seed);
  const [ageLo, ageHi] = customer.ageRange ?? [25, 45];

  const segQuotas = allocateQuotas(customer.segments, count);
  const segPool: CustomerSegment[] = [];
  customer.segments.forEach((seg, idx) => {
    const quota = segQuotas[idx] ?? 0;
    for (let k = 0; k < quota; k++) segPool.push(seg);
  });
  shuffleInPlace(segPool, rng);

  const behQuotas = allocateQuotas(customer.behaviours, count);
  const behPool: CustomerBehaviour[] = [];
  customer.behaviours.forEach((beh, idx) => {
    const quota = behQuotas[idx] ?? 0;
    for (let k = 0; k < quota; k++) behPool.push(beh);
  });
  shuffleInPlace(behPool, rng);

  const names = shuffleInPlace([...FIRST_NAMES], rng);
  while (names.length < count) {
    const suffix = Math.floor(names.length / FIRST_NAMES.length) + 1;
    names.push(...FIRST_NAMES.map((n) => `${n} ${suffix}`));
  }

  const habits = customer.habits ?? [];
  const personas: BuyerPersona[] = [];
  for (let i = 0; i < count; i++) {
    const seg = segPool[i] ?? customer.segments[0];
    const beh = behPool[i] ?? customer.behaviours[0];
    if (!seg || !beh) continue;
    const [incLo, incHi] = seg.income;
    const rawIncome = incLo + rng() * (incHi - incLo);
    const income = Math.round(rawIncome / 1000) * 1000;
    const age = Math.floor(ageLo + rng() * Math.max(1, ageHi - ageLo + 1));
    const objection = customer.objections[Math.floor(rng() * customer.objections.length)] ?? 'Price';
    const habit = habits.length > 0 ? (habits[Math.floor(rng() * habits.length)] ?? '') : '';

    personas.push({
      id: `P${String(i + 1).padStart(3, '0')}`,
      name: names[i] ?? `Buyer ${i + 1}`,
      age,
      segment: seg.name,
      income,
      behaviour: beh.name,
      behaviourHow: beh.how ?? '',
      objection,
      habit,
    });
  }

  return personas;
}

function buildGroupBreakdown(
  answers: BuyerAnswer[],
  personaMap: Map<string, BuyerPersona>,
  keySelector: (p: BuyerPersona) => string,
): GroupBreakdown[] {
  const groups = new Map<string, { answered: number; buys: number }>();
  for (const ans of answers) {
    const p = personaMap.get(ans.id);
    if (!p) continue;
    const key = keySelector(p);
    const curr = groups.get(key) ?? { answered: 0, buys: 0 };
    curr.answered += 1;
    if (ans.buys) curr.buys += 1;
    groups.set(key, curr);
  }
  return Array.from(groups.entries()).map(([name, stats]) => ({
    name,
    answered: stats.answered,
    buys: stats.buys,
    buyRate: stats.answered > 0 ? stats.buys / stats.answered : 0,
  }));
}

/**
 * Aggregates buyer answers into buy rate, segment/behaviour splits,
 * top pass reasons, and top flip triggers.
 */
export function tallyBuyerPanel(answers: BuyerAnswer[], personas: BuyerPersona[]): PanelTally {
  const personaMap = new Map(personas.map((p) => [p.id, p]));
  const validAnswers = answers.filter((a) => personaMap.has(a.id));
  const buys = validAnswers.filter((a) => a.buys).length;
  const answered = validAnswers.length;
  const passes = answered - buys;

  const reasonGroups = new Map<BuyerReasonCode, { count: number; quotes: string[] }>();
  const flipCounts = new Map<string, number>();

  for (const ans of validAnswers) {
    if (!ans.buys) {
      const existing = reasonGroups.get(ans.reasonCode) ?? { count: 0, quotes: [] };
      existing.count += 1;
      if (ans.reason.trim() && existing.quotes.length < 3) {
        existing.quotes.push(ans.reason.trim());
      }
      reasonGroups.set(ans.reasonCode, existing);
    }
    const trigger = ans.wouldChangeMyMind.trim();
    if (trigger) {
      flipCounts.set(trigger, (flipCounts.get(trigger) ?? 0) + 1);
    }
  }

  const topPassReasons = Array.from(reasonGroups.entries())
    .map(([code, data]) => ({ code, count: data.count, sampleQuotes: data.quotes }))
    .toSorted((a, b) => b.count - a.count);

  const topFlipTriggers = Array.from(flipCounts.entries())
    .map(([trigger, count]) => ({ trigger, count }))
    .toSorted((a, b) => b.count - a.count)
    .slice(0, 5);

  return {
    totalPersonas: personas.length,
    answered,
    missing: Math.max(0, personas.length - answered),
    buys,
    passes,
    buyRate: answered > 0 ? buys / answered : 0,
    bySegment: buildGroupBreakdown(validAnswers, personaMap, (p) => p.segment),
    byBehaviour: buildGroupBreakdown(validAnswers, personaMap, (p) => p.behaviour),
    topPassReasons,
    topFlipTriggers,
    answers: validAnswers,
  };
}

function deterministicEvaluatePersona(
  persona: BuyerPersona,
  pitch: string,
  currentPrice: number,
  seed: number,
): BuyerAnswer {
  const rng = createSeededRng(seed + persona.age * 31 + persona.income);
  const lowerPitch = pitch.toLowerCase();
  const hasGuarantee = /guarantee|refund|money[- ]back|trial|free/.test(lowerPitch);
  const hasUrgency = /today|limited|batch|launch|first/.test(lowerPitch);
  const isPriceSensitive = /price|budget|discount|cheap|deal/i.test(persona.behaviour);

  // Baseline willingness anchored to income & behaviour
  const incomeFactor = Math.min(1.3, Math.max(0.7, persona.income / 65000));
  const willingnessMultiplier = (isPriceSensitive ? 0.85 : 1.05) * incomeFactor * (0.85 + rng() * 0.35);

  const tooCheap = Math.max(0.5, Math.round(currentPrice * 0.45 * willingnessMultiplier * 100) / 100);
  const cheap = Math.max(tooCheap + 0.5, Math.round(currentPrice * 0.72 * willingnessMultiplier * 100) / 100);
  const expensive = Math.max(cheap + 0.5, Math.round(currentPrice * 1.08 * willingnessMultiplier * 100) / 100);
  const tooExpensive = Math.max(expensive + 0.5, Math.round(currentPrice * 1.38 * willingnessMultiplier * 100) / 100);

  let buyScore = 0.32;
  if (currentPrice <= cheap) buyScore += 0.3;
  else if (currentPrice <= expensive) buyScore += 0.1;
  else buyScore -= 0.25;

  if (hasGuarantee) buyScore += 0.14;
  if (hasUrgency) buyScore += 0.06;
  if (isPriceSensitive && currentPrice > cheap) buyScore -= 0.15;

  const buys = rng() < Math.min(0.9, Math.max(0.05, buyScore));
  const reasonCode: BuyerReasonCode = buys
    ? (/whatsapp|instant|minute|fast|skip/i.test(lowerPitch) ? 'convenience' : 'need')
    : (isPriceSensitive || currentPrice > expensive ? 'price' : 'trust');

  return {
    id: persona.id,
    buys,
    purchasesFirstMonth: buys ? (rng() > 0.5 ? 2 : 1) : 0,
    reasonCode,
    reason: buys
      ? `Fits my routine as a ${persona.segment.toLowerCase()} at $${currentPrice}.`
      : `Hesitant because: ${persona.objection}`,
    objection: persona.objection,
    wouldChangeMyMind: buys ? '' : (hasGuarantee ? 'Lower introductory price or bundle' : 'Risk-free guarantee or first-order trial'),
    priceTooCheap: tooCheap,
    priceCheap: cheap,
    priceExpensive: expensive,
    priceTooExpensive: tooExpensive,
  };
}

export interface SimulatePanelOptions {
  customer: CustomerProfile;
  pitch: string;
  currentPrice?: number;
  count?: number;
  seed?: number;
  evaluator?: (persona: BuyerPersona, pitch: string) => Promise<BuyerAnswer>;
}

/**
 * Deals personas, evaluates the pitch across all buyers (via custom evaluator or
 * deterministic offline model), tallies results, and computes Van Westendorp pricing.
 */
export async function simulateBuyerPanel(options: SimulatePanelOptions): Promise<PanelSimulationResult> {
  if (!options.pitch?.trim()) {
    throw new FounderInputError('pitch must be non-empty');
  }
  const count = options.count ?? 20;
  const seed = options.seed ?? 7;
  const currentPrice = options.currentPrice ?? 25;
  if (!Number.isFinite(currentPrice) || currentPrice <= 0) {
    throw new FounderInputError('currentPrice must be above zero');
  }

  const personas = dealBuyerPersonas(options.customer, count, seed);
  const evaluator = options.evaluator;
  const answers: BuyerAnswer[] = evaluator
    ? await Promise.all(personas.map((p) => evaluator(p, options.pitch)))
    : personas.map((p) => deterministicEvaluatePersona(p, options.pitch, currentPrice, seed));

  const tally = tallyBuyerPanel(answers, personas);

  const priceResponses: PriceResponse[] = tally.answers.map((a) => ({
    tooCheap: a.priceTooCheap,
    cheap: a.priceCheap,
    expensive: a.priceExpensive,
    tooExpensive: a.priceTooExpensive,
  }));

  let pricing: VanWestendorpResult | null = null;
  try {
    pricing = analyzeVanWestendorp(priceResponses, options.currentPrice);
  } catch (err) {
    if (!(err instanceof FounderInputError)) throw err;
  }

  return { personas, tally, pricing };
}
