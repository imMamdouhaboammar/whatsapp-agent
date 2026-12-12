import { describe, expect, it } from 'bun:test';
import {
  calculateCognitiveReadingDelay,
  calculateBubbleTypingDelay,
} from '../src/domain/whatsapp-rhythm';

describe('WhatsApp empirical rhythm', () => {
  it('calculates cognitive reading delay within human psychological boundaries (600 - 3000ms)', () => {
    const delayShort = calculateCognitiveReadingDelay('تمام');
    const delayMedium = calculateCognitiveReadingDelay('أنا راجع من الشغل ومحتاج نتكلم بخصوص الشحنة اللي بعتناها الأسبوع اللي فات');
    const delayBurst = calculateCognitiveReadingDelay('رسالة سريعة', 3);

    expect(delayShort).toBeGreaterThanOrEqual(600);
    expect(delayShort).toBeLessThanOrEqual(3000);

    expect(delayMedium).toBeGreaterThanOrEqual(900);
    expect(delayMedium).toBeLessThanOrEqual(3000);

    expect(delayBurst).toBeGreaterThanOrEqual(delayShort);
  });

  it('calculates realistic bubble typing latency', () => {
    const delay = calculateBubbleTypingDelay('معلش يا صاحبي كل حاجة هتتظبط');
    expect(delay).toBeGreaterThanOrEqual(650);
    expect(delay).toBeLessThanOrEqual(3200);
  });
});
