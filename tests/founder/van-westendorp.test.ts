import { describe, expect, test } from 'bun:test';
import { FounderInputError } from '../../src/founder/unit-economics';
import { analyzeVanWestendorp, type PriceResponse } from '../../src/founder/van-westendorp';

const VALID_RESPONSES: PriceResponse[] = [
  { tooCheap: 2.5, cheap: 4.0, expensive: 6.5, tooExpensive: 8.5 },
  { tooCheap: 3.0, cheap: 4.5, expensive: 7.0, tooExpensive: 9.0 },
  { tooCheap: 3.0, cheap: 5.0, expensive: 7.5, tooExpensive: 10.0 },
  { tooCheap: 3.5, cheap: 5.0, expensive: 8.0, tooExpensive: 10.5 },
  { tooCheap: 2.0, cheap: 3.5, expensive: 6.0, tooExpensive: 8.0 },
  { tooCheap: 3.5, cheap: 5.5, expensive: 8.5, tooExpensive: 11.0 },
  { tooCheap: 4.0, cheap: 5.5, expensive: 8.0, tooExpensive: 10.0 },
  { tooCheap: 3.0, cheap: 4.5, expensive: 7.0, tooExpensive: 9.5 },
];

describe('analyzeVanWestendorp', () => {
  test('computes PMC, OPP, IPP, PME and price position inside acceptable range', () => {
    const res = analyzeVanWestendorp(VALID_RESPONSES, 6.5);
    expect(res.n).toBe(8);
    expect(res.dropped).toBe(0);
    expect(res.points.pmc).not.toBeNull();
    expect(res.points.pme).not.toBeNull();
    expect(res.points.opp).not.toBeNull();
    expect(res.points.ipp).not.toBeNull();
    const { pmc, pme } = res.points;
    if (pmc === null || pme === null) throw new Error('Expected non-null PMC and PME');
    expect(pmc).toBeLessThanOrEqual(pme);
    expect(res.pricePosition).toBe('inside');
  });

  test('drops out-of-order responses and counts them accurately', () => {
    const mixed: PriceResponse[] = [
      ...VALID_RESPONSES,
      { tooCheap: 8.0, cheap: 4.0, expensive: 6.0, tooExpensive: 9.0 }, // out of order
      { tooCheap: 0, cheap: 4.0, expensive: 6.0, tooExpensive: 9.0 }, // non-positive
    ];
    const res = analyzeVanWestendorp(mixed, 20);
    expect(res.n).toBe(8);
    expect(res.dropped).toBe(2);
    expect(res.pricePosition).toBe('above');
  });

  test('throws FounderInputError when fewer than 5 valid responses exist', () => {
    expect(() => analyzeVanWestendorp(VALID_RESPONSES.slice(0, 4))).toThrow(FounderInputError);
  });
});
