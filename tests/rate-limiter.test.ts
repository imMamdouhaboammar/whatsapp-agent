import { describe, expect, it } from 'bun:test';
import { HumanRateLimiter } from '../src/domain/rate-limiter';

describe('HumanRateLimiter', () => {
  it('detects duplicate messages sent in rapid succession', () => {
    const limiter = new HumanRateLimiter();
    const chat = '12345@s.whatsapp.net';
    expect(limiter.isDuplicate(chat, 'Hello there')).toBe(false);
    expect(limiter.isDuplicate(chat, 'Hello there')).toBe(true);
    expect(limiter.isDuplicate(chat, 'Different message')).toBe(false);
  });

  it('serializes executions in the per-chat queue', async () => {
    const limiter = new HumanRateLimiter();
    const chat = 'user@s.whatsapp.net';
    const executed: number[] = [];

    await Promise.all([
      limiter.enqueue(chat, async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        executed.push(1);
      }),
      limiter.enqueue(chat, async () => {
        executed.push(2);
      })
    ]);

    expect(executed).toEqual([1, 2]);
  });
});
