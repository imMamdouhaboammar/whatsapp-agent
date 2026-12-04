import { describe, expect, it } from 'bun:test';
import { ArabicNormalizer } from '../src/domain/arabic-normalizer';
import {
  SemanticMemoryCache,
  computeLexicalSimilarity,
  scoreBM25Plus,
} from '../src/domain/enterprise-memory';
import { MemoryStore } from '../src/domain/memory-store';

describe('ArabicNormalizer (Dhakira-inspired)', () => {
  const normalizer = new ArabicNormalizer();

  it('unifies alif variants, strips diacritics and tatweel, and converts Arabic-Indic numerals', () => {
    const raw = 'أَحْمَدُ يَشْرَبُ القَهْوَةَ العَرَبِيَّةَ مـع ١٢٣ ضَيْفاً؟';
    const searchNorm = normalizer.normalizeForSearch(raw);
    expect(searchNorm).toBe('احمد يشرب القهوه العربيه مع 123 ضيفا?');
  });

  it('applies dialect-aware preservation for Egyptian taa marbuta and Maghrebi alif maksura', () => {
    const egyptian = normalizer.normalize('القهوة جميلة', 'Egyptian');
    expect(egyptian).toBe('القهوة جميلة');

    const msa = normalizer.normalize('القهوة جميلة', 'MSA');
    expect(msa).toBe('القهوه جميله');

    const maghrebi = normalizer.normalize('على مرسى', 'Maghrebi');
    expect(maghrebi).toBe('على مرسى');
  });

  it('detects Egyptian, Gulf, Levantine, Maghrebi, and English dialects', () => {
    expect(normalizer.detectDialect('ازيك يا باشا عامل ايه دلوقتي؟').dialect).toBe('Egyptian');
    expect(normalizer.detectDialect('شلونك الحين وش الاخبار زين').dialect).toBe('Gulf');
    expect(normalizer.detectDialect('كيفك شو الاخبار هلق بدي اسأل').dialect).toBe('Levantine');
    expect(normalizer.detectDialect('لاباس كيداير بزاف مزيان دابا').dialect).toBe('Maghrebi');
    expect(normalizer.detectDialect('Hello, I would like to book an appointment').dialect).toBe('English');
  });
});

describe('EnterpriseMemoryStore (AUDN, Knowledge Graph, Hybrid RRF)', () => {
  it('rejects sensitive credentials fail-closed without persisting', async () => {
    const store = new MemoryStore({ dataDir: ':memory:' });
    const dummySecret = ['sk', 'live', '998877665544332211'].join('-');

    const res1 = await store.consolidateMemory({
      scopeId: '201000000001@s.whatsapp.net',
      text: `My password is ${dummySecret}`,
    });
    expect(res1.action).toBe('NOOP');
    expect(res1.reason).toContain('sensitive credentials');

    const res2 = await store.consolidateMemory({
      scopeId: '201000000001@s.whatsapp.net',
      text: 'كلمة السر الخاصة بي هي 123456',
    });
    expect(res2.action).toBe('NOOP');

    const stored = store.getEnterpriseMemories({ scopeId: '201000000001@s.whatsapp.net' });
    expect(stored.length).toBe(0);
    store.close();
  });

  it('performs zero-LLM fast-path ADD and exact Arabic-normalized deduplication NOOP', async () => {
    const store = new MemoryStore({ dataDir: ':memory:' });
    const chatId = '201000000002@s.whatsapp.net';

    const first = await store.consolidateMemory({
      scopeId: chatId,
      text: 'أحب القهوة العربية بدون سكر',
      category: 'preference',
      sourceMessageId: 'msg-1',
    });
    expect(first.action).toBe('ADD');
    expect(first.usedLlm).toBe(false);
    expect(first.memory?.category).toBe('preference');

    // Same fact with diacritics, tatweel, and different alif/taa-marbuta forms -> NOOP
    const duplicate = await store.consolidateMemory({
      scopeId: chatId,
      text: 'احب القهـوه العربـيه بدون سكر',
      category: 'preference',
    });
    expect(duplicate.action).toBe('NOOP');
    expect(duplicate.usedLlm).toBe(false);
    expect(first.targetId).toBeDefined();
    if (first.targetId) {
      expect(duplicate.targetId).toBe(first.targetId);
    }

    const all = store.getEnterpriseMemories({ scopeId: chatId });
    expect(all.length).toBe(1);
    store.close();
  });

  it('invokes AUDN resolver only on mid-band overlapping facts and executes UPDATE/DELETE', async () => {
    const store = new MemoryStore({ dataDir: ':memory:' });
    const chatId = '201000000003@s.whatsapp.net';

    const initial = await store.consolidateMemory({
      scopeId: chatId,
      text: 'العميل يفضل التوصيل صباحا في القاهرة',
    });
    expect(initial.action).toBe('ADD');

    let resolverCalls = 0;
    const updated = await store.consolidateMemory(
      {
        scopeId: chatId,
        text: 'العميل يفضل التوصيل مساء في القاهرة',
      },
      {
        resolver: async (_newFact, candidates) => {
          resolverCalls++;
          return {
            action: 'UPDATE',
            targetId: candidates[0]?.id,
            mergedText: 'العميل يفضل التوصيل مساء في القاهرة بدلا من الصباح',
            reason: 'Updated delivery time preference',
          };
        },
      }
    );

    expect(resolverCalls).toBe(1);
    expect(updated.action).toBe('UPDATE');
    expect(updated.usedLlm).toBe(true);
    expect(updated.memory?.textOriginal).toContain('مساء');

    const deleted = await store.consolidateMemory(
      {
        scopeId: chatId,
        text: 'العميل لا يفضل التوصيل مساء في القاهرة بدلا من الصباح',
      },
      {
        resolver: async (_newFact, candidates) => ({
          action: 'DELETE',
          targetId: candidates[0]?.id,
          reason: 'Preference cancelled',
        }),
      }
    );
    expect(deleted.action).toBe('DELETE');
    expect(store.getEnterpriseMemories({ scopeId: chatId }).length).toBe(0);
    store.close();
  });

  it('builds temporal entity-relationship graph and supports invalidation', () => {
    const store = new MemoryStore({ dataDir: ':memory:' });
    const em = store.getEnterpriseMemoryStore();
    const chatId = '201000000004@s.whatsapp.net';

    const person = em.upsertEntity({ scopeId: chatId, name: 'أحمد علي', entityType: 'person' });
    const org1 = em.upsertEntity({ scopeId: chatId, name: 'شركة النيل', entityType: 'org' });
    const org2 = em.upsertEntity({ scopeId: chatId, name: 'شركة المستقبل', entityType: 'org' });

    // Upserting with normalized Arabic variant merges into the same entity
    const samePerson = em.upsertEntity({ scopeId: chatId, name: 'احمد على', entityType: 'person' });
    expect(samePerson.id).toBe(person.id);

    const rel1 = em.addRelationship({
      scopeId: chatId,
      sourceEntityId: person.id,
      targetEntityId: org1.id,
      relation: 'works_at',
    });
    em.addRelationship({
      scopeId: chatId,
      sourceEntityId: person.id,
      targetEntityId: org2.id,
      relation: 'advises',
    });

    const beforeInvalidate = em.getEntityNeighbors('default', chatId, 'احمد', 2, 20);
    expect(beforeInvalidate.entities.length).toBe(3);
    expect(beforeInvalidate.relationships.length).toBe(2);

    expect(em.invalidateRelationship('default', chatId, rel1.id)).toBe(true);
    const afterInvalidate = em.getEntityNeighbors('default', chatId, 'احمد', 2, 20);
    expect(afterInvalidate.relationships.length).toBe(1);
    expect(afterInvalidate.relationships[0]?.targetEntityId).toBe(org2.id);

    store.close();
  });

  it('performs zero-LLM hybrid retrieval (BM25+ + Graph + Vector RRF) and increments access count', async () => {
    const store = new MemoryStore({ dataDir: ':memory:' });
    const em = store.getEnterpriseMemoryStore();
    const chatId = '201000000005@s.whatsapp.net';

    await store.consolidateMemory({
      scopeId: chatId,
      text: 'العميل يطلب باقة الأعمال الشهرية بانتظام',
      category: 'preference',
    });
    await store.consolidateMemory({
      scopeId: chatId,
      text: 'عنوان الشحن في الرياض حي العليا شارع ١٥',
      category: 'fact',
    });

    const person = em.upsertEntity({ scopeId: chatId, name: 'خالد', entityType: 'person' });
    const city = em.upsertEntity({ scopeId: chatId, name: 'الرياض', entityType: 'place' });
    em.addRelationship({ scopeId: chatId, sourceEntityId: person.id, targetEntityId: city.id, relation: 'lives_in' });

    const results = await store.searchEnterpriseMemory({
      scopeId: chatId,
      query: 'عنوان خالد في الرياض شارع 15',
      limit: 5,
    });

    expect(results.length).toBeGreaterThan(0);
    expect(results[0]?.record.textOriginal).toContain('الرياض');
    expect(results[0]?.sources).toContain('bm25');
    expect(results[0]?.sources).toContain('graph');

    const topId = results[0]?.record.id;
    expect(topId).toBeDefined();
    const refreshed = topId ? em.getMemoryById(topId) : undefined;
    expect(refreshed?.accessCount).toBe(1);
    store.close();
  });

  it('isolates memories by brandId and scope and excludes expired memories', async () => {
    const store = new MemoryStore({ dataDir: ':memory:' });
    const now = 1_700_000_000_000;

    await store.consolidateMemory({
      brandId: 'brand-a',
      scopeId: 'chat-1',
      text: 'خصم خاص ١٠٪ للعميل',
    }, { now });

    await store.consolidateMemory({
      brandId: 'brand-b',
      scopeId: 'chat-1',
      text: 'خصم خاص ٢٠٪ للعميل',
      expiresAt: now + 5000,
    }, { now });

    const brandAResults = await store.searchEnterpriseMemory({
      brandId: 'brand-a',
      scopeId: 'chat-1',
      query: 'خصم',
      now: now + 1000,
    });
    expect(brandAResults.length).toBe(1);
    expect(brandAResults[0]?.record.textOriginal).toContain('10%');

    const brandBExpired = await store.searchEnterpriseMemory({
      brandId: 'brand-b',
      scopeId: 'chat-1',
      query: 'خصم',
      now: now + 10000,
    });
    expect(brandBExpired.length).toBe(0);
    store.close();
  });

  it('upgrades FoldRepository.searchMemory with Arabic-normalized BM25+ ranking', () => {
    const store = new MemoryStore({ dataDir: ':memory:' });
    const chatId = '201000000006@s.whatsapp.net';
    store.saveChat({ id: chatId, name: 'Test', unreadCount: 0, isGroup: false, agentMode: 'autopilot' });

    store.addMessage({
      id: 'm1',
      chatId,
      sender: chatId,
      text: 'أريد حجز موعد صيانة يوم الثلاثاء الساعة ٣ عصرا',
      timestamp: 1000,
      isFromMe: false,
      type: 'text',
    });
    store.addMessage({
      id: 'm2',
      chatId,
      sender: chatId,
      text: 'مرحبا كيف حالك اليوم',
      timestamp: 2000,
      isFromMe: false,
      type: 'text',
    });

    const hits = store.searchMemory(chatId, 'حجز صيانه الساعه 3', 10);
    expect(hits.messages.length).toBe(1);
    expect(hits.messages[0]?.id).toBe('m1');
    store.close();
  });
});

describe('SemanticMemoryCache & BM25+ utilities', () => {
  it('enforces O(1) bounded eviction and TTL expiration', () => {
    const cache = new SemanticMemoryCache<string>({ maxEntries: 16, ttlMs: 5000 });
    const t0 = 1000;
    for (let i = 0; i < 20; i++) {
      cache.set(`key-${i}`, `val-${i}`, t0);
    }
    expect(cache.size).toBe(16);
    expect(cache.get('key-0', t0)).toBeUndefined();
    expect(cache.get('key-19', t0)).toBe('val-19');
    expect(cache.get('key-19', t0 + 6000)).toBeUndefined();
  });

  it('computes lexical similarity and BM25+ scores accurately', () => {
    expect(computeLexicalSimilarity('أحمد يحب القهوة', 'احمد يحب القهوه')).toBe(1);
    const docs = ['توصيل الطلب في القاهرة', 'حجز تذكرة طيران'];
    const ranked = scoreBM25Plus('القاهرة توصيل', docs, (d) => d);
    expect(ranked[0]?.item).toBe('توصيل الطلب في القاهرة');
  });
});
