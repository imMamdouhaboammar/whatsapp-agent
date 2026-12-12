import { describe, expect, it } from 'bun:test';
import { MessageSplitter } from '../src/domain/message-splitter';

describe('MessageSplitter', () => {
  const splitter = new MessageSplitter();

  it('preserves short replies as a single bubble', () => {
    const text = 'أهلاً يا صديقي، تمام الحمد لله!';
    const bubbles = splitter.split(text);
    expect(bubbles.length).toBe(1);
    expect(bubbles[0]).toBe(text);
  });

  it('splits response with ||| delimiter into timed bubbles', () => {
    const rawText = 'أهلاً يا صاحبي!|||لسه مخلص مشوار مهم|||هروح آكل كشري تحب تيجي معايا؟';
    const bubbles = splitter.split(rawText);

    expect(bubbles.length).toBe(3);
    expect(bubbles[0]).toBe('أهلاً يا صاحبي!');
    expect(bubbles[1]).toBe('لسه مخلص مشوار مهم');
    expect(bubbles[2]).toBe('هروح آكل كشري تحب تيجي معايا؟');
  });

  it('splits multi-thought long messages into natural conversational bubbles', () => {
    const text = `أهلاً بحضرتك يا أستاذ أحمد، تشرفنا جداً!

بخصوص باقات الذكاء الاصطناعي للأتمتة، عندنا باقة مخصصة للشركات الصغيرة وباقة متقدمة للمؤسسات.

تحب نرتب مكالمة توضيحية سريعة بكرة نوضحلك التفاصيل العملية؟`;

    const bubbles = splitter.split(text);
    expect(bubbles.length).toBeGreaterThanOrEqual(2);
    expect(bubbles[0]).toContain('أهلاً بحضرتك يا أستاذ أحمد');
    expect(bubbles.some((b) => b.includes('بخصوص باقات'))).toBe(true);
  });

  it('never silently drops content when replying in more than three paragraphs', () => {
    const text=['الجزء الأول طويل ويصف الطلب بشكل واضح','المعلومات الثانية متاحة في السجل','التفاصيل الثالثة مهمة','تفاصيل رابعة لا يجب فقدانها'].join('\n\n');
    const bubbles=splitter.split(text);
    expect(bubbles.length).toBeLessThanOrEqual(3);
    for(const paragraph of text.split('\n\n'))expect(bubbles.join('\n')).toContain(paragraph);
  });

});
