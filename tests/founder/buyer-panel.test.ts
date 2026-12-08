import { describe, expect, test } from 'bun:test';
import {
  dealBuyerPersonas,
  simulateBuyerPanel,
  tallyBuyerPanel,
  type CustomerProfile,
} from '../../src/founder/buyer-panel';

const SAMPLE_CUSTOMER: CustomerProfile = {
  business: 'Matcha Cafe Express',
  target: 'Urban professionals aged 24-38 ordering morning drinks via WhatsApp',
  ageRange: [24, 38],
  segments: [
    { name: 'Daily Office Commuter', share: 0.5, income: [55000, 95000] },
    { name: 'Remote Creative', share: 0.3, income: [45000, 85000] },
    { name: 'Weekend Treat Buyer', share: 0.2, income: [40000, 75000] },
  ],
  behaviours: [
    { name: 'Convenience First', share: 0.4, how: 'Orders ahead on WhatsApp to skip lines' },
    { name: 'Price Sensitive', share: 0.35, how: 'Compares per-cup cost against home brew' },
    { name: 'Quality Seeker', share: 0.25, how: 'Reads ingredients and ceremonial grade notes' },
  ],
  objections: [
    '$6.50 is steep for a daily drink',
    'My usual coffee shop is closer',
    'Takes too long to pick up in the morning',
  ],
  habits: ['Checks WhatsApp before leaving home', 'Grabs coffee between 8am and 10am'],
};

describe('dealBuyerPersonas', () => {
  test('deals deterministic persona cards for the same seed and count', () => {
    const first = dealBuyerPersonas(SAMPLE_CUSTOMER, 20, 42);
    const second = dealBuyerPersonas(SAMPLE_CUSTOMER, 20, 42);
    expect(first).toHaveLength(20);
    expect(first).toEqual(second);
    expect(first[0]?.id).toBe('P001');
    expect(first[19]?.id).toBe('P020');
  });

  test('allocates segment shares by largest remainder', () => {
    const personas = dealBuyerPersonas(SAMPLE_CUSTOMER, 20, 7);
    const commuterCount = personas.filter((p) => p.segment === 'Daily Office Commuter').length;
    const remoteCount = personas.filter((p) => p.segment === 'Remote Creative').length;
    const weekendCount = personas.filter((p) => p.segment === 'Weekend Treat Buyer').length;
    expect(commuterCount).toBe(10);
    expect(remoteCount).toBe(6);
    expect(weekendCount).toBe(4);
  });
});

describe('simulateBuyerPanel & tallyBuyerPanel', () => {
  test('tallies deterministic offline simulation with segment breakdown and Van Westendorp pricing', async () => {
    const result = await simulateBuyerPanel({
      customer: SAMPLE_CUSTOMER,
      pitch: 'Ceremonial iced matcha latte for $6.50, ready in 90 seconds via WhatsApp pre-order.',
      currentPrice: 6.5,
      count: 20,
      seed: 42,
    });

    expect(result.tally.totalPersonas).toBe(20);
    expect(result.tally.answered).toBe(20);
    expect(result.tally.buys + result.tally.passes).toBe(20);
    expect(result.tally.buyRate).toBeGreaterThanOrEqual(0);
    expect(result.tally.buyRate).toBeLessThanOrEqual(1);
    expect(result.tally.bySegment.length).toBe(3);
    expect(result.tally.byBehaviour.length).toBe(3);
    expect(result.pricing).not.toBeNull();
    expect(result.pricing?.points.pmc).not.toBeNull();
    expect(result.pricing?.points.pme).not.toBeNull();
  });

  test('tallyBuyerPanel handles partial responses and aggregates top flip triggers', () => {
    const personas = dealBuyerPersonas(SAMPLE_CUSTOMER, 6, 11);
    const tally = tallyBuyerPanel(
      [
        {
          id: personas[0]?.id ?? 'P001',
          buys: true,
          purchasesFirstMonth: 8,
          reasonCode: 'convenience',
          reason: 'Skipping the morning line saves 10 minutes.',
          objection: '',
          wouldChangeMyMind: '',
          priceTooCheap: 3,
          priceCheap: 5,
          priceExpensive: 7,
          priceTooExpensive: 9,
        },
        {
          id: personas[1]?.id ?? 'P002',
          buys: false,
          purchasesFirstMonth: 0,
          reasonCode: 'price',
          reason: 'Too expensive for every day.',
          objection: '$6.50 adds up fast.',
          wouldChangeMyMind: '5-drink bundle discount',
          priceTooCheap: 2.5,
          priceCheap: 4,
          priceExpensive: 6,
          priceTooExpensive: 7.5,
        },
      ],
      personas,
    );

    expect(tally.answered).toBe(2);
    expect(tally.missing).toBe(4);
    expect(tally.buys).toBe(1);
    expect(tally.passes).toBe(1);
    expect(tally.buyRate).toBeCloseTo(0.5, 4);
    expect(tally.topFlipTriggers[0]).toEqual({ trigger: '5-drink bundle discount', count: 1 });
  });
});
