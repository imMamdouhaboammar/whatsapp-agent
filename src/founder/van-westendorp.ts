import { FounderInputError } from './unit-economics';

export interface PriceResponse {
  tooCheap: number;
  cheap: number;
  expensive: number;
  tooExpensive: number;
}

export interface VanWestendorpPoints {
  pmc: number | null;
  pme: number | null;
  opp: number | null;
  ipp: number | null;
}

export interface VanWestendorpResult {
  n: number;
  dropped: number;
  points: VanWestendorpPoints;
  acceptableRange: [number | null, number | null];
  median: PriceResponse;
  pricePosition: 'inside' | 'below' | 'above' | null;
}

function isValidPriceResponse(r: PriceResponse): boolean {
  const values = [r.tooCheap, r.cheap, r.expensive, r.tooExpensive];
  if (values.some((v) => typeof v !== 'number' || !Number.isFinite(v) || v <= 0)) {
    return false;
  }
  return r.tooCheap <= r.cheap && r.cheap <= r.expensive && r.expensive <= r.tooExpensive;
}

function findCrossing(grid: number[], falling: number[], rising: number[]): number | null {
  for (let i = 1; i < grid.length; i++) {
    const g0 = grid[i - 1];
    const g1 = grid[i];
    const f0 = falling[i - 1];
    const f1 = falling[i];
    const r0 = rising[i - 1];
    const r1 = rising[i];
    if (
      g0 === undefined || g1 === undefined ||
      f0 === undefined || f1 === undefined ||
      r0 === undefined || r1 === undefined
    ) {
      continue;
    }
    const d0 = r0 - f0;
    const d1 = r1 - f1;
    if (d0 <= 0 && d1 >= 0 && d1 !== d0) {
      const t = -d0 / (d1 - d0);
      return g0 + t * (g1 - g0);
    }
    if (d0 === 0) {
      return g0;
    }
  }
  return null;
}

function medianOf(nums: number[]): number {
  const sorted = nums.toSorted((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

/**
 * Computes Van Westendorp Price Sensitivity Meter intersections (PMC, PME, OPP, IPP).
 * Drops incomplete or non-monotonic rows and requires at least 5 valid responses.
 */
export function analyzeVanWestendorp(
  responses: PriceResponse[],
  currentPrice?: number,
): VanWestendorpResult {
  const valid: PriceResponse[] = [];
  let dropped = 0;

  for (const r of responses) {
    if (!r || !isValidPriceResponse(r)) {
      dropped += 1;
      continue;
    }
    valid.push(r);
  }

  if (valid.length < 5) {
    throw new FounderInputError(`Van Westendorp requires at least 5 valid responses (got ${valid.length})`);
  }

  const lo = Math.min(...valid.map((r) => r.tooCheap));
  const hi = Math.max(...valid.map((r) => r.tooExpensive));
  const step = Math.max(0.01, Math.round(((hi - lo) / 400) * 100) / 100);

  const grid: number[] = [];
  for (let p = lo; p <= hi + 1e-9; p += step) {
    grid.push(Math.round(p * 10000) / 10000);
  }

  const n = valid.length;
  const tc = grid.map((p) => valid.filter((r) => r.tooCheap >= p).length / n);
  const ch = grid.map((p) => valid.filter((r) => r.cheap >= p).length / n);
  const ex = grid.map((p) => valid.filter((r) => r.expensive <= p).length / n);
  const te = grid.map((p) => valid.filter((r) => r.tooExpensive <= p).length / n);

  const notCheap = ch.map((v) => 1 - v);
  const notExpensive = ex.map((v) => 1 - v);

  const pmc = findCrossing(grid, tc, notCheap);
  const pme = findCrossing(grid, notExpensive, te);
  const opp = findCrossing(grid, tc, te);
  const ipp = findCrossing(grid, ch, ex);

  let pricePosition: 'inside' | 'below' | 'above' | null = null;
  if (typeof currentPrice === 'number' && Number.isFinite(currentPrice) && pmc !== null && pme !== null) {
    if (currentPrice < pmc) pricePosition = 'below';
    else if (currentPrice > pme) pricePosition = 'above';
    else pricePosition = 'inside';
  }

  return {
    n,
    dropped,
    points: { pmc, pme, opp, ipp },
    acceptableRange: [pmc, pme],
    median: {
      tooCheap: medianOf(valid.map((r) => r.tooCheap)),
      cheap: medianOf(valid.map((r) => r.cheap)),
      expensive: medianOf(valid.map((r) => r.expensive)),
      tooExpensive: medianOf(valid.map((r) => r.tooExpensive)),
    },
    pricePosition,
  };
}
