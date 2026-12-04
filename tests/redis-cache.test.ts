import { describe, expect, it } from 'bun:test';
import { RedisMemoryCache } from '../src/domain/redis-cache';
import { MemoryStore } from '../src/domain/memory-store';

describe('RedisMemoryCache (Smart L2 Fallback)', () => {
  it('stays disabled when REDIS_URL is unset and fails open cleanly', async () => {
    const cache = new RedisMemoryCache({ url: '' });
    expect(cache.isConfigured).toBe(false);
    expect(await cache.getJson('test-key')).toBeUndefined();
    expect(await cache.setJson('test-key', { ok: true })).toBe(false);
    expect(await cache.ping()).toBe(false);
    cache.close();
  });

  it('fails open without crashing when Redis is unreachable', async () => {
    const cache = new RedisMemoryCache({ url: 'redis://127.0.0.1:59999' });
    expect(cache.isConfigured).toBe(true);
    expect(await cache.getJson('unreachable-key')).toBeUndefined();
    expect(await cache.setJson('unreachable-key', { ok: true })).toBe(false);

    // Subsequent calls within backoff window return immediately
    expect(await cache.getJson('unreachable-key')).toBeUndefined();
    cache.close();
  });

  it('EnterpriseMemoryStore works seamlessly when Redis is unconfigured', async () => {
    const store = new MemoryStore({ dataDir: ':memory:' });
    const decision = await store.consolidateMemory({
      scopeId: '201000000099@s.whatsapp.net',
      text: 'العميل يفضل التواصل عبر الرسائل الصوتية',
      category: 'preference',
    });
    expect(decision.action).toBe('ADD');
    store.close();
  });
});
