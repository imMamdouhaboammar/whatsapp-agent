import { describe, expect, it, spyOn } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  consonantSkeleton,
  extractTokenBigrams,
  hasRecencyIntent,
  isSearchStopword,
  stemBilingualToken,
} from '../src/domain/arabic-normalizer';
import {
  EXCLUSIVE_RELATIONS,
  EnterpriseMemoryStore,
  scoreBM25Plus,
} from '../src/domain/enterprise-memory';
import { MemoryStore, createPointInTimeMemoryView } from '../src/domain/memory-store';

function required<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error('Expected a present test fixture value');
  return value;
}

describe('Feature 1: Bilingual stopwords, stemming, consonant skeleton, bigrams & multi-layer BM25+', () => {
  it('identifies normalized Arabic and English search stopwords without matching content tokens', () => {
    for (const stop of ['في', 'من', 'على', 'الى', 'مع', 'هذا', 'التي', 'كان']) {
      expect(isSearchStopword(stop)).toBe(true);
    }
    for (const stop of ['the', 'is', 'in', 'to', 'and', 'with', 'from', 'have']) {
      expect(isSearchStopword(stop)).toBe(true);
    }
    for (const content of ['توصيل', 'مهندس', 'القاهره', 'director', 'warranty', 'cairo']) {
      expect(isSearchStopword(content)).toBe(false);
    }
  });

  it('keeps the Arabic personal name علي distinct from the preposition على in mixed lexical searches', () => {
    const wrong = 'سامي وافق على العقد';
    const correct = 'علي وافق العقد';
    const ranked = scoreBM25Plus('علي العقد', [wrong, correct], (d) => d);
    expect(ranked[0]?.item).toBe(correct);
    expect(required(ranked[0]).score).toBeGreaterThan(required(ranked[1]).score);
    expect(isSearchStopword('علي')).toBe(false);
    expect(isSearchStopword('على')).toBe(true);
  });

  it('stems bilingual Arabic and English tokens while preserving short-stem safety (>= 3 chars)', () => {
    expect(stemBilingualToken('التوصيل')).toBe('توصيل');
    expect(stemBilingualToken('توصيل')).toBe('توصيل');
    expect(stemBilingualToken('مهندسين')).toBe('مهندس');
    expect(stemBilingualToken('مهندس')).toBe('مهندس');
    expect(stemBilingualToken('الام')).toBe('الام');

    expect(stemBilingualToken('directed')).toBe('direct');
    expect(stemBilingualToken('director')).toBe('direct');
    expect(stemBilingualToken('ring')).toBe('ring');
    expect(stemBilingualToken('bed')).toBe('bed');
  });

  it('computes ASCII consonant skeletons on stemmed tokens and rejects short, Arabic, or low-consonant stems', () => {
    expect(consonantSkeleton(stemBilingualToken('directed'))).toBe('drct');
    expect(consonantSkeleton(stemBilingualToken('director'))).toBe('drct');
    expect(consonantSkeleton('direct')).toBe('drct');
    expect(consonantSkeleton('running')).toBe('rng');

    expect(consonantSkeleton('مهندس')).toBeNull();
    expect(consonantSkeleton('cat')).toBeNull();
    expect(consonantSkeleton('area')).toBeNull();
    expect(consonantSkeleton('ooze')).toBeNull();
  });

  it('extracts stopword-filtered adjacent token bigrams bounded to 128 per document', () => {
    const bigrams = extractTokenBigrams(['ahmed', 'in', 'the', 'cairo', 'office', 'with', 'sales']);
    expect(bigrams).toEqual(['ahmed_cairo', 'cairo_office', 'office_sales']);

    const manyTokens = Array.from({ length: 200 }, (_, i) => `token${i}`);
    const bounded = extractTokenBigrams(manyTokens);
    expect(bounded.length).toBe(128);
    expect(bounded[0]).toBe('token0_token1');
    expect(bounded[127]).toBe('token127_token128');
  });

  it('improves recall via Arabic morphological stems, English consonant skeletons, entity bigrams, and coverage bonus', () => {
    const arabicTarget = 'خدمة التوصيل السريع مع المهندسين في الفرع الرئيسي';
    const arabicDocs = [
      arabicTarget,
      'فاتورة الكهرباء الشهرية للمكتب',
      'جدول الاجتماعات الأسبوعي للفريق',
    ];
    const arabicRanked = scoreBM25Plus('توصيل مهندس', arabicDocs, (d) => d);
    expect(arabicRanked.length).toBeGreaterThan(0);
    expect(arabicRanked[0]?.item).toBe(arabicTarget);

    const englishTarget = 'She directed the flagship launch campaign';
    const englishDocs = [
      englishTarget,
      'Monthly warehouse inventory report',
    ];
    const englishRanked = scoreBM25Plus('director', englishDocs, (d) => d);
    expect(englishRanked.length).toBeGreaterThan(0);
    expect(englishRanked[0]?.item).toBe(englishTarget);

    const skeletonTarget = 'Approved by drect committee on Monday';
    const skeletonDocs = [
      skeletonTarget,
      'Unrelated catering receipt',
    ];
    const skeletonRanked = scoreBM25Plus('director', skeletonDocs, (d) => d);
    expect(skeletonRanked.length).toBeGreaterThan(0);
    expect(skeletonRanked[0]?.item).toBe(skeletonTarget);

    // Two equal-length docs with identical unigrams differing ONLY in 'cairo'/'marina' adjacency
    const docSplit = 'cairo express marina delivery slot';
    const docAdjacent = 'express cairo marina slot delivery';
    const bigramRanked = scoreBM25Plus('cairo marina', [docSplit, docAdjacent], (d) => d);
    expect(bigramRanked.length).toBe(2);
    expect(bigramRanked[0]?.item).toBe(docAdjacent);
    expect(required(bigramRanked[0]).score).toBeGreaterThan(required(bigramRanked[1]).score);

    const stopwordOnlyRanked = scoreBM25Plus('في من', ['عرض خاص في الفرع من اليوم'], (d) => d);
    expect(stopwordOnlyRanked.length).toBe(1);
  });
});

describe('Feature 2: Bounded rare-bigram bridge graph & 1-hop spreading activation', () => {
  it('retrieves cross-turn neighbor memories via rare entity bigrams with source "spread" and zero direct query overlap', async () => {
    const store = new MemoryStore({ dataDir: ':memory:' });
    const chatId = '201011110001@s.whatsapp.net';
    const baseNow = 1_700_000_000_000;

    // Anchor memory matched directly by BM25 on "espresso morning shift"
    await store.consolidateMemory(
      {
        scopeId: chatId,
        text: 'Customer ordered Atlas Horizon espresso machine for morning shift',
        category: 'fact',
      },
      { now: baseNow }
    );

    // 1-hop neighbor sharing ONLY the rare bigram "atlas_horizon" (zero query-token overlap)
    await store.consolidateMemory(
      {
        scopeId: chatId,
        text: 'Atlas Horizon warranty includes complimentary annual calibration and filter replacement',
        category: 'fact',
      },
      { now: baseNow + 1000 }
    );

    // Unrelated distractors so rare-bigram df cap (2 <= df <= min(8, max(3, floor(N/5)))) is exercised
    const distractors = [
      'Quarterly tax invoice sent to accounting desk',
      'Warehouse parking pass renewed for delivery van',
      'Reception desk requested extra thermal paper rolls',
      'Security badge issued for temporary contractor',
      'Solar panel inspection scheduled next Thursday',
      'Office air conditioning filter cleaned yesterday',
      'Backup generator fuel level checked at noon',
      'Conference room projector bulb replaced',
      'Courier pickup window moved to afternoon',
      'Staff uniform sizes confirmed for summer',
    ];
    for (const [i, text] of distractors.entries()) {
      await store.consolidateMemory(
        {
          scopeId: chatId,
          text,
          category: 'fact',
        },
        { now: baseNow + 2000 + i * 100 }
      );
    }

    const results = await store.searchEnterpriseMemory({
      scopeId: chatId,
      query: 'espresso morning shift',
      limit: 5,
      now: baseNow + 10_000,
    });

    const warrantyHit = results.find((r) => r.record.textOriginal.includes('complimentary annual calibration'));
    expect(warrantyHit).toBeDefined();
    expect(warrantyHit?.sources).toContain('spread');
    expect(warrantyHit?.sources).not.toContain('bm25');

    store.close();
  });

  it('does not bridge through high-frequency common bigrams exceeding the rare-bigram df threshold', async () => {
    const store = new MemoryStore({ dataDir: ':memory:' });
    const chatId = '201011110002@s.whatsapp.net';
    const baseNow = 1_700_000_000_000;

    // Anchor with unique query token "zirconium" + ubiquitous bigram "monthly_plan"
    await store.consolidateMemory(
      {
        scopeId: chatId,
        text: 'Monthly plan upgrade includes zirconium hardware bundle',
        category: 'fact',
      },
      { now: baseNow }
    );

    // 10 lexically distinct docs sharing ONLY the "monthly_plan" bigram (df = 11 > 8 max cap)
    const commonBigramDocs = [
      'Monthly plan covers dental clinic sterilization supplies and autoclaves',
      'Monthly plan schedules botanical garden irrigation sprinklers every Tuesday',
      'Monthly plan funds aerospace telemetry calibration inside hangar seven',
      'Monthly plan tracks bakery sourdough fermentation humidity across ovens',
      'Monthly plan audits maritime container cranes along harbor berth nine',
      'Monthly plan supports violin luthier varnish curing workshop acoustics',
      'Monthly plan coordinates alpine ski lift cable tension diagnostics',
      'Monthly plan manages aquarium coral reef salinity filtration pumps',
      'Monthly plan finances textile weaving loom shuttle lubrication cycles',
      'Monthly plan oversees astronomy observatory dome shutter motor relays',
    ];
    for (const [i, text] of commonBigramDocs.entries()) {
      await store.consolidateMemory(
        {
          scopeId: chatId,
          text,
          category: 'fact',
        },
        { now: baseNow + (i + 1) * 1000 }
      );
    }

    const storedAll = store.getEnterpriseMemories({ scopeId: chatId, now: baseNow + 20_000 });
    expect(storedAll.length).toBeGreaterThanOrEqual(11);

    const results = await store.searchEnterpriseMemory({
      scopeId: chatId,
      query: 'zirconium hardware bundle',
      limit: 10,
      now: baseNow + 20_000,
    });

    const spreadHits = results.filter((r) => r.sources.includes('spread'));
    expect(spreadHits.length).toBe(0);

    store.close();
  });
});

describe('Feature 3: Bilingual recency intent & recency trace boost', () => {
  it('detects Arabic (MSA/Egyptian/Gulf/Levantine) and English recency cues via exact token-set membership without substring false positives', () => {
    expect(hasRecencyIntent('فين فرع العميل دلوقتي؟')).toBe(true);
    expect(hasRecencyIntent('ما هو العنوان حالياً؟')).toBe(true);
    expect(hasRecencyIntent('وش الخطة الحين؟')).toBe(true);
    expect(hasRecencyIntent('شو الوضع هلق؟')).toBe(true);
    expect(hasRecencyIntent('What is the latest shipping preference?')).toBe(true);
    expect(hasRecencyIntent('current subscription status')).toBe(true);

    // Adversary substring false positives: "know" contains "now", "renew" contains "new", "everlasting" contains "last"
    expect(hasRecencyIntent('Do you know the address?')).toBe(false);
    expect(hasRecencyIntent('Please renew the subscription')).toBe(false);
    expect(hasRecencyIntent('Everlasting quality guarantee')).toBe(false);
    expect(hasRecencyIntent('snowfall weather forecast')).toBe(false);
  });

  it('boosts newer memories above older comparable memories on Egyptian, MSA, and English recency queries', async () => {
    const store = new MemoryStore({ dataDir: ':memory:' });
    const chatId = '201011110003@s.whatsapp.net';
    const tOld = 1_700_000_000_000;
    const tNew = tOld + 60_000;

    await store.consolidateMemory(
      {
        scopeId: chatId,
        text: 'باقة شحن سريعة لفرع الاسكندرية المعتاد',
        category: 'preference',
      },
      { now: tOld }
    );
    await store.consolidateMemory(
      {
        scopeId: chatId,
        text: 'باقة شحن سريعة لفرع المعادي المعتمد',
        category: 'preference',
      },
      { now: tNew }
    );

    const arBaseline = await store.searchEnterpriseMemory({
      scopeId: chatId,
      query: 'باقة شحن سريعة',
      limit: 5,
      now: tNew + 500,
    });
    expect(arBaseline.length).toBe(2);
    const arBaselineNew = required(arBaseline.find((r) => r.record.textOriginal.includes('المعادي')));
    const arBaselineOld = required(arBaseline.find((r) => r.record.textOriginal.includes('الاسكندرية')));
    expect(arBaselineNew.score / arBaselineOld.score).toBeLessThan(1.02);

    const egyptianHits = await store.searchEnterpriseMemory({
      scopeId: chatId,
      query: 'باقة شحن سريعة دلوقتي',
      limit: 5,
      now: tNew + 1000,
    });
    expect(egyptianHits.length).toBe(2);
    expect(egyptianHits[0]?.record.textOriginal).toContain('المعادي');
    expect(required(egyptianHits[0]).score / required(egyptianHits[1]).score).toBeGreaterThan(1.12);

    const msaHits = await store.searchEnterpriseMemory({
      scopeId: chatId,
      query: 'باقة شحن سريعة حالياً',
      limit: 5,
      now: tNew + 2000,
    });
    expect(msaHits.length).toBe(2);
    expect(msaHits[0]?.record.textOriginal).toContain('المعادي');
    expect(required(msaHits[0]).score / required(msaHits[1]).score).toBeGreaterThan(1.12);

    const englishChatId = '201011110004@s.whatsapp.net';
    await store.consolidateMemory(
      {
        scopeId: englishChatId,
        text: 'Shipping preference uses coastal courier depot alpha',
        category: 'preference',
      },
      { now: tOld }
    );
    await store.consolidateMemory(
      {
        scopeId: englishChatId,
        text: 'Shipping preference uses downtown courier depot beta',
        category: 'preference',
      },
      { now: tNew }
    );

    const enBaseline = await store.searchEnterpriseMemory({
      scopeId: englishChatId,
      query: 'shipping preference courier depot',
      limit: 5,
      now: tNew + 500,
    });
    expect(enBaseline.length).toBe(2);
    const enBaselineNew = required(enBaseline.find((r) => r.record.textOriginal.includes('beta')));
    const enBaselineOld = required(enBaseline.find((r) => r.record.textOriginal.includes('alpha')));
    expect(enBaselineNew.score / enBaselineOld.score).toBeLessThan(1.02);

    const englishHits = await store.searchEnterpriseMemory({
      scopeId: englishChatId,
      query: 'latest shipping preference courier depot',
      limit: 5,
      now: tNew + 1000,
    });
    expect(englishHits.length).toBe(2);
    expect(englishHits[0]?.record.textOriginal).toContain('beta');
    expect(required(englishHits[0]).score / required(englishHits[1]).score).toBeGreaterThan(1.12);

    store.close();
  });
});

describe('Feature 4: Bi-temporal exclusive superseding, chronology safety, idempotency & asOf time-travel', () => {
  it('does not expose later-recorded backdated assertions to replay', () => {
    const clock = spyOn(Date, 'now').mockReturnValue(1000);
    const store = new MemoryStore({ dataDir: ':memory:' });
    try {
      const em = store.getEnterpriseMemoryStore();
      const scopeId = 'late-recorded';
      const source = em.upsertEntity({ scopeId, name: 'Person', now: 100 });
      const target = em.upsertEntity({ scopeId, name: 'Company', now: 100 });
      clock.mockReturnValue(3000);
      const late = em.addRelationship({ scopeId, sourceEntityId: source.id, targetEntityId: target.id, relation: 'works_at', validFrom: 100 });
      expect(late.createdAt).toBe(3000);
      expect(createPointInTimeMemoryView(store, 2000).getMemoryGraphNeighbors('default', scopeId, 'Person').relationships).toEqual([]);
      expect(createPointInTimeMemoryView(store, 3500).getMemoryGraphNeighbors('default', scopeId, 'Person').relationships.map(r => r.id)).toEqual([late.id]);
      // Effective-time analysis using all current knowledge remains available.
      expect(store.getMemoryGraphNeighbors('default', scopeId, 'Person', 2, 20, 200).relationships.map(r => r.id)).toEqual([late.id]);
    } finally { store.close(); clock.mockRestore(); }
  });

  it('reconstructs entity and relationship details as they were known before subsequent corrections', () => {
    const clock = spyOn(Date, 'now').mockReturnValue(1000);
    const store = new MemoryStore({ dataDir: ':memory:' });
    try {
      const em = store.getEnterpriseMemoryStore();
      const scopeId = 'recorded-history';
      const source = em.upsertEntity({ scopeId, name: 'Person', summary: 'Original', metadata: { status: 'old' }, now: 100 });
      const a = em.upsertEntity({ scopeId, name: 'Alpha', now: 100 });
      const b = em.upsertEntity({ scopeId, name: 'Beta', now: 100 });
      const first = em.addRelationship({ scopeId, sourceEntityId: source.id, targetEntityId: a.id, relation: 'works_at', validFrom: 100, confidence: 0.5, sourceMessageId: 'original' });
      clock.mockReturnValue(2000);
      em.upsertEntity({ scopeId, name: 'Person', summary: 'Updated', metadata: { status: 'new' }, now: 100 });
      em.addRelationship({ scopeId, sourceEntityId: source.id, targetEntityId: a.id, relation: 'works_at', validFrom: 100, confidence: 0.9, sourceMessageId: 'correction' });
      clock.mockReturnValue(3000);
      const second = em.addRelationship({ scopeId, sourceEntityId: source.id, targetEntityId: b.id, relation: 'works_at', validFrom: 150 });
      const oldView = createPointInTimeMemoryView(store, 1500).getMemoryGraphNeighbors('default', scopeId, 'Person');
      expect(oldView.entities.find(e => e.id === source.id)).toMatchObject({ summary: 'Original', metadata: { status: 'old' } });
      expect(oldView.relationships).toEqual([expect.objectContaining({ id: first.id, confidence: 0.5, sourceMessageId: 'original', isValid: true })]);
      expect(oldView.relationships[0]?.validUntil).toBeUndefined();
      const corrected = createPointInTimeMemoryView(store, 2500).getMemoryGraphNeighbors('default', scopeId, 'Person');
      expect(corrected.entities.find(e => e.id === source.id)).toMatchObject({ summary: 'Updated', metadata: { status: 'new' } });
      expect(corrected.relationships).toEqual([expect.objectContaining({ id: first.id, confidence: 0.9, sourceMessageId: 'correction' })]);
      expect(createPointInTimeMemoryView(store, 3500).getMemoryGraphNeighbors('default', scopeId, 'Person').relationships.map(r => r.id)).toEqual([second.id]);
      clock.mockReturnValue(4000);
      em.invalidateRelationship('default', scopeId, second.id, 175);
      expect(createPointInTimeMemoryView(store, 3500).getMemoryGraphNeighbors('default', scopeId, 'Person').relationships.map(r => r.id)).toEqual([second.id]);
      expect(createPointInTimeMemoryView(store, 4500).getMemoryGraphNeighbors('default', scopeId, 'Person').relationships).toEqual([]);
    } finally { store.close(); clock.mockRestore(); }
  });

  it('starts legacy transaction history at migration and preserves versions across reopen', () => {
    const clock = spyOn(Date, 'now').mockReturnValue(1000);
    const dir = mkdtempSync(join(tmpdir(), 'wa-graph-history-'));
    const path = join(dir, 'graph.db');
    let db = new Database(path);
    try {
      const legacy = new EnterpriseMemoryStore(db);
      const scopeId = 'legacy-history';
      const source = legacy.upsertEntity({ scopeId, name: 'Person', summary: 'Legacy', now: 100 });
      const target = legacy.upsertEntity({ scopeId, name: 'Company', now: 100 });
      const edge = legacy.addRelationship({ scopeId, sourceEntityId: source.id, targetEntityId: target.id, relation: 'works_at', validFrom: 100 });
      // Reconstruct the schema before transaction-time versioning, which also predates schema versions.
      db.run('DROP TABLE schema_migrations');
      db.run('DROP TRIGGER IF EXISTS memory_entity_history_delete');
      db.run('DROP TRIGGER IF EXISTS memory_relationship_history_delete');
      db.run('DROP TABLE memory_graph_versions');
      db.close();
      clock.mockReturnValue(3000);
      db = new Database(path);
      const upgraded = new EnterpriseMemoryStore(db);
      expect(upgraded.getEntityNeighbors('default', scopeId, 'Person', 2, 20, 500, 2500)).toEqual({ entities: [], relationships: [] });
      expect(upgraded.getEntityNeighbors('default', scopeId, 'Person', 2, 20, 500, 3000).relationships.map(r => r.id)).toEqual([edge.id]);
      clock.mockReturnValue(4000);
      upgraded.upsertEntity({ scopeId, name: 'Person', summary: 'Revised', now: 100 });
      db.close();
      db = new Database(path);
      const reopened = new EnterpriseMemoryStore(db);
      expect(reopened.getEntityNeighbors('default', scopeId, 'Person', 2, 20, 500, 3500).entities.find(e => e.id === source.id)?.summary).toBe('Legacy');
      expect(reopened.getEntityNeighbors('default', scopeId, 'Person', 2, 20, 500, 4500).entities.find(e => e.id === source.id)?.summary).toBe('Revised');
      expect(reopened.getEntityNeighbors('other-brand', scopeId, 'Person', 2, 20, 500, 4500)).toEqual({ entities: [], relationships: [] });
      db.run('DELETE FROM memory_relationships WHERE id = ?', [edge.id]);
      expect(db.query("SELECT COUNT(*) AS n FROM memory_graph_versions WHERE kind = 'relationship' AND record_id = ?").get(edge.id)).toEqual({ n: 0 });
    } finally { db.close(); clock.mockRestore(); rmSync(dir, { recursive: true, force: true }); }
  });

  it('keeps all versions of a replacement at one recorded-time cutoff after clock rollback', () => {
    const clock = spyOn(Date, 'now').mockReturnValue(3000);
    const db = new Database(':memory:');
    try {
      const em = new EnterpriseMemoryStore(db);
      const scopeId = 'clock-rollback';
      const source = em.upsertEntity({ scopeId, name: 'Person', now: 100 });
      const a = em.upsertEntity({ scopeId, name: 'Alpha', now: 100 });
      const b = em.upsertEntity({ scopeId, name: 'Beta', now: 100 });
      em.addRelationship({ scopeId, sourceEntityId: source.id, targetEntityId: a.id, relation: 'works_at', validFrom: 100 });
      clock.mockReturnValue(2000);
      const second = em.addRelationship({ scopeId, sourceEntityId: source.id, targetEntityId: b.id, relation: 'works_at', validFrom: 150 });
      expect(second.createdAt).toBe(3000);
      expect(em.getEntityNeighbors('default', scopeId, 'Person', 2, 20, 500, 2500).relationships).toEqual([]);
      expect(em.getEntityNeighbors('default', scopeId, 'Person', 2, 20, 500, 3500).relationships.map(r => r.id)).toEqual([second.id]);
    } finally { db.close(); clock.mockRestore(); }
  });

  it('serializes concurrent upgrades of a legacy relationship schema', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'wa-memless-migration-'));
    const path = join(dir, 'legacy.db');
    const db = new Database(path);
    const children: Array<{ exited: Promise<number>; kill(): void }> = [];
    try {
      const em = new EnterpriseMemoryStore(db);
      const scopeId = 'migration';
      const source = em.upsertEntity({ scopeId, name: 'Person', now: 100 });
      const target = em.upsertEntity({ scopeId, name: 'Company', now: 100 });
      const rel = em.addRelationship({ scopeId, sourceEntityId: source.id, targetEntityId: target.id, relation: 'works_at', validFrom: 100 });
      db.run('ALTER TABLE memory_relationships DROP COLUMN invalidated_at');
      db.run('ALTER TABLE memory_relationships DROP COLUMN superseded_by');
      db.run('DROP TABLE schema_migrations');
      // Hold a writer lock while each child reaches the schema probe.
      db.run('PRAGMA journal_mode = WAL');
      db.run('BEGIN IMMEDIATE');
      const gate = join(dir, 'go');
      const script = `
        import { Database } from 'bun:sqlite';
        import { existsSync } from 'node:fs';
        import { EnterpriseMemoryStore } from './src/domain/enterprise-memory';
        const db = new Database(process.argv[1]);
        db.run('PRAGMA busy_timeout = 5000');
        while (!existsSync(process.argv[2])) await Bun.sleep(2);
        try { new EnterpriseMemoryStore(db); } finally { db.close(); }
      `;
      for (let i = 0; i < 8; i++) {
        children.push(Bun.spawn([process.execPath, '--no-env-file', '-e', script, path, gate], { stdout: 'ignore', stderr: 'ignore' }));
      }
      await Bun.write(gate, 'go');
      await Bun.sleep(150);
      db.run('COMMIT');
      expect(await Promise.all(children.map(child => child.exited))).toEqual(Array(8).fill(0));
      const reopened = new EnterpriseMemoryStore(db);
      expect(reopened.getEntityNeighbors('default', scopeId, 'Person', 2, 20, 150).relationships.map(r => r.id)).toEqual([rel.id]);
      expect(db.query('PRAGMA table_info(memory_relationships)').all()).toEqual(expect.arrayContaining([
        expect.objectContaining({ name: 'invalidated_at' }), expect.objectContaining({ name: 'superseded_by' }),
      ]));
    } finally {
      if (db.inTransaction) db.run('ROLLBACK');
      for (const child of children) child.kill();
      await Promise.allSettled(children.map(child => child.exited));
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 15000);

  it('supersedes a legacy noncanonical exclusive relationship without crossing scopes', () => {
    const db = new Database(':memory:');
    try {
      const em = new EnterpriseMemoryStore(db);
      const scopeId = 'legacy-label';
      const source = em.upsertEntity({ scopeId, name: 'Person', now: 100 });
      const a = em.upsertEntity({ scopeId, name: 'Old', now: 100 });
      const b = em.upsertEntity({ scopeId, name: 'New', now: 100 });
      const old = em.addRelationship({ scopeId, sourceEntityId: source.id, targetEntityId: a.id, relation: 'works_at', validFrom: 100 });
      db.run('UPDATE memory_relationships SET relation = ? WHERE id = ?', ['  Works_At  ', old.id]);
      const replacement = em.resolveAndUpsertRelationship({ scopeId, sourceEntityId: source.id, targetEntityId: b.id, relation: 'works_at', validFrom: 200 });
      expect(replacement.supersededIds).toEqual([old.id]);
      expect(em.getEntityNeighbors('default', scopeId, 'Person', 2, 30, 250).relationships.map(r => r.id)).toEqual([replacement.relationship.id]);
    } finally { db.close(); }
  });

  it('persists custom exclusivity across store reopen and omitted flags', () => {
    const db = new Database(':memory:');
    try {
      const em = new EnterpriseMemoryStore(db);
      const scopeId = 'custom-exclusive';
      const source = em.upsertEntity({ scopeId, name: 'Person', now: 100 });
      const a = em.upsertEntity({ scopeId, name: 'Old', now: 100 });
      const b = em.upsertEntity({ scopeId, name: 'New', now: 100 });
      const first = em.addRelationship({ scopeId, sourceEntityId: source.id, targetEntityId: a.id, relation: 'Primary Owner', validFrom: 100, exclusive: true });
      const reopened = new EnterpriseMemoryStore(db);
      const next = reopened.resolveAndUpsertRelationship({ scopeId, sourceEntityId: source.id, targetEntityId: b.id, relation: 'primary owner', validFrom: 200 });
      expect(next.supersededIds).toEqual([first.id]);
      expect(reopened.getEntityNeighbors('default', scopeId, 'Person', 2, 30, 250).relationships.map(r => r.id)).toEqual([next.relationship.id]);
    } finally { db.close(); }
  });

  it('does not resurrect an older assertion after a newer relationship was invalidated', () => {
    const db = new Database(':memory:');
    try {
      const em = new EnterpriseMemoryStore(db);
      const scopeId = 'late-assertion';
      const source = em.upsertEntity({ scopeId, name: 'Person', now: 100 });
      const a = em.upsertEntity({ scopeId, name: 'Old', now: 100 });
      const b = em.upsertEntity({ scopeId, name: 'New', now: 100 });
      const newer = em.addRelationship({ scopeId, sourceEntityId: source.id, targetEntityId: b.id, relation: 'works_at', validFrom: 200 });
      em.invalidateRelationship('default', scopeId, newer.id, 300);
      const older = em.addRelationship({ scopeId, sourceEntityId: source.id, targetEntityId: a.id, relation: 'works_at', validFrom: 100 });
      expect(older.validUntil).toBe(200);
      expect(em.getEntityNeighbors('default', scopeId, 'Person', 2, 30, 350).relationships).toEqual([]);
    } finally { db.close(); }
  });

  it('clips an overlapping prior historical interval when a late exclusive assertion arrives', () => {
    const db = new Database(':memory:');
    try {
      const em = new EnterpriseMemoryStore(db);
      const scopeId = 'historical-overlap';
      const source = em.upsertEntity({ scopeId, name: 'Person', now: 100 });
      const [a, b, c, d] = ['Alpha', 'Beta', 'Gamma', 'Delta'].map(name => em.upsertEntity({ scopeId, name, now: 100 }));
      const add = (targetEntityId: string, validFrom: number) =>
        em.addRelationship({ scopeId, sourceEntityId: source.id, targetEntityId, relation: 'works_at', validFrom });
      const first = add(required(a).id, 100);
      const second = add(required(b).id, 200);
      const current = add(required(c).id, 300);
      const late = add(required(d).id, 150);
      expect(late.validUntil).toBe(200);
      for (const [at, id] of [[125, first.id], [175, late.id], [250, second.id], [350, current.id]] as const) {
        expect(em.getEntityNeighbors('default', scopeId, 'Person', 2, 30, at).relationships.map(r => r.id)).toEqual([id]);
      }
    } finally { db.close(); }
  });

  it('extends an active same-target edge earlier and clips the conflicting former target', () => {
    const db = new Database(':memory:');
    try {
      const em = new EnterpriseMemoryStore(db);
      const scopeId = 'earlier-confirmation';
      const source = em.upsertEntity({ scopeId, name: 'Person', now: 100 });
      const a = em.upsertEntity({ scopeId, name: 'Alpha', now: 100 });
      const b = em.upsertEntity({ scopeId, name: 'Beta', now: 100 });
      const add = (targetEntityId: string, validFrom: number) =>
        em.addRelationship({ scopeId, sourceEntityId: source.id, targetEntityId, relation: 'works_at', validFrom });
      const first = add(a.id, 100);
      const current = add(b.id, 300);
      const late = add(b.id, 200);
      expect(late.id).toBe(current.id);
      expect(late.validFrom).toBe(200);
      expect(em.getEntityNeighbors('default', scopeId, 'Person', 2, 30, 150).relationships.map(r => r.id)).toEqual([first.id]);
      expect(em.getEntityNeighbors('default', scopeId, 'Person', 2, 30, 250).relationships.map(r => r.id)).toEqual([current.id]);
    } finally { db.close(); }
  });

  it('exports canonical EXCLUSIVE_RELATIONS set', () => {
    for (const rel of [
      'works_at',
      'lives_in',
      'status_is',
      'assigned_to',
      'reports_to',
      'role_is',
      'preferred_branch',
      'preferred_payment',
      'current_plan',
      'uses_model',
      'current_phase',
    ]) {
      expect(EXCLUSIVE_RELATIONS.has(rel)).toBe(true);
    }
  });

  it('rejects cross-scope and cross-brand relationship endpoints', () => {
    const store = new MemoryStore({ dataDir: ':memory:' });
    try {
      const em = store.getEnterpriseMemoryStore();
      const source = em.upsertEntity({ brandId: 'tenant-a', scopeId: 'scope-a', name: 'Source' });
      const otherScope = em.upsertEntity({ brandId: 'tenant-a', scopeId: 'scope-b', name: 'Other scope' });
      const otherBrand = em.upsertEntity({ brandId: 'tenant-b', scopeId: 'scope-a', name: 'Other brand' });
      for (const target of [otherScope, otherBrand]) {
        expect(() => em.resolveAndUpsertRelationship({ brandId: 'tenant-a', scopeId: 'scope-a', sourceEntityId: source.id, targetEntityId: target.id, relation: 'works_at' })).toThrow();
      }
      expect(em.getEntityNeighbors('tenant-a', 'scope-a', 'Source').relationships).toEqual([]);
    } finally {
      store.close();
    }
  });

  it('does not return a graph edge when its endpoint is absent from the requested snapshot', () => {
    const store = new MemoryStore({ dataDir: ':memory:' });
    try {
      const em = store.getEnterpriseMemoryStore();
      const scopeId = 'scope-a';
      const source = em.upsertEntity({ scopeId, name: 'Source', now: 100 });
      const target = em.upsertEntity({ scopeId, name: 'Target', now: 300 });
      em.resolveAndUpsertRelationship({ scopeId, sourceEntityId: source.id, targetEntityId: target.id, relation: 'works_at', validFrom: 100 });
      const graph = em.getEntityNeighbors('default', scopeId, 'Source', 2, 30, 200);
      expect(graph.entities.map((e) => e.id)).toEqual([source.id]);
      expect(graph.relationships).toEqual([]);
    } finally { store.close(); }
  });

  it('rejects invalid relationship end timestamps without mutating the active edge', () => {
    const store = new MemoryStore({ dataDir: ':memory:' });
    try {
      const em = store.getEnterpriseMemoryStore();
      const scopeId = 'scope-a';
      const source = em.upsertEntity({ scopeId, name: 'Source', now: 100 });
      const target = em.upsertEntity({ scopeId, name: 'Target', now: 100 });
      const rel = em.resolveAndUpsertRelationship({ scopeId, sourceEntityId: source.id, targetEntityId: target.id, relation: 'works_at', validFrom: 100 }).relationship;
      for (const end of [99, Number.NaN, Number.POSITIVE_INFINITY]) {
        expect(() => em.invalidateRelationship('default', scopeId, rel.id, end)).toThrow();
      }
      expect(em.getEntityNeighbors('default', scopeId, 'Source').relationships[0]?.id).toBe(rel.id);
    } finally {
      store.close();
    }
  });

  it('canonicalizes relation casing/whitespace and atomically supersedes prior exclusive edges', () => {
    const store = new MemoryStore({ dataDir: ':memory:' });
    const em = store.getEnterpriseMemoryStore();
    const chatId = '201011110010@s.whatsapp.net';
    const t1 = 1_700_000_001_000;
    const t2 = 1_700_000_002_000;

    const person = em.upsertEntity({ scopeId: chatId, name: 'أحمد علي', entityType: 'person', now: t1 });
    const org1 = em.upsertEntity({ scopeId: chatId, name: 'شركة النيل', entityType: 'org', now: t1 });
    const org2 = em.upsertEntity({ scopeId: chatId, name: 'شركة المستقبل', entityType: 'org', now: t2 });

    const first = em.resolveAndUpsertRelationship({
      scopeId: chatId,
      sourceEntityId: person.id,
      targetEntityId: org1.id,
      relation: '  Works_At  ',
      validFrom: t1,
    });
    expect(first.relationship.relation).toBe('works_at');
    expect(first.relationship.isValid).toBe(true);
    expect(first.supersededIds).toEqual([]);

    const second = em.resolveAndUpsertRelationship({
      scopeId: chatId,
      sourceEntityId: person.id,
      targetEntityId: org2.id,
      relation: 'works_at',
      validFrom: t2,
    });
    expect(second.relationship.relation).toBe('works_at');
    expect(second.relationship.isValid).toBe(true);
    expect(second.supersededIds).toEqual([first.relationship.id]);

    // Verify historical row carries full bi-temporal superseding fields
    const atT1 = em.getEntityNeighbors('default', chatId, 'احمد', 2, 20, t1);
    expect(atT1.relationships.length).toBe(1);
    const oldRel = required(atT1.relationships[0]);
    expect(oldRel.id).toBe(first.relationship.id);
    expect(oldRel.isValid).toBe(false);
    expect(oldRel.validUntil).toBe(t2);
    expect(oldRel.invalidatedAt).toBe(t2);
    expect(oldRel.supersededBy).toBe(second.relationship.id);

    // Custom exclusive relation also supersedes atomically
    const mgr1 = em.upsertEntity({ scopeId: chatId, name: 'سارة', entityType: 'person', now: t1 });
    const mgr2 = em.upsertEntity({ scopeId: chatId, name: 'كريم', entityType: 'person', now: t2 });
    const m1 = em.resolveAndUpsertRelationship({
      scopeId: chatId,
      sourceEntityId: person.id,
      targetEntityId: mgr1.id,
      relation: 'Primary  Owner',
      exclusive: true,
      validFrom: t1,
    });
    expect(m1.relationship.relation).toBe('primary owner');

    const m2 = em.resolveAndUpsertRelationship({
      scopeId: chatId,
      sourceEntityId: person.id,
      targetEntityId: mgr2.id,
      relation: 'primary owner',
      exclusive: true,
      validFrom: t2,
    });
    expect(m2.supersededIds).toEqual([m1.relationship.id]);

    // Backward-compatible addRelationship delegates to exclusive resolution
    const city1 = em.upsertEntity({ scopeId: chatId, name: 'القاهرة', entityType: 'place', now: t1 });
    const city2 = em.upsertEntity({ scopeId: chatId, name: 'الرياض', entityType: 'place', now: t2 });
    em.addRelationship({ scopeId: chatId, sourceEntityId: person.id, targetEntityId: city1.id, relation: 'lives_in', validFrom: t1 });
    const live2 = em.addRelationship({ scopeId: chatId, sourceEntityId: person.id, targetEntityId: city2.id, relation: 'Lives_In', validFrom: t2 });
    const current = em.getEntityNeighbors('default', chatId, 'احمد', 2, 20);
    const activeLives = current.relationships.filter((r) => r.relation === 'lives_in');
    expect(activeLives.length).toBe(1);
    expect(activeLives[0]?.id).toBe(live2.id);

    store.close();
  });

  it('reuses an identical active (source, relation, target) edge idempotently without creating duplicate rows', () => {
    const store = new MemoryStore({ dataDir: ':memory:' });
    const em = store.getEnterpriseMemoryStore();
    const chatId = '201011110011@s.whatsapp.net';
    const t1 = 1_700_000_010_000;

    const person = em.upsertEntity({ scopeId: chatId, name: 'عمر', entityType: 'person', now: t1 });
    const org = em.upsertEntity({ scopeId: chatId, name: 'شركة النور', entityType: 'org', now: t1 });

    const r1 = em.resolveAndUpsertRelationship({
      scopeId: chatId,
      sourceEntityId: person.id,
      targetEntityId: org.id,
      relation: 'works_at',
      confidence: 0.7,
      validFrom: t1,
    });
    const r2 = em.resolveAndUpsertRelationship({
      scopeId: chatId,
      sourceEntityId: person.id,
      targetEntityId: org.id,
      relation: 'WORKS_AT',
      confidence: 0.95,
      sourceMessageId: 'msg-updated',
      validFrom: t1 + 5000,
    });

    expect(r2.relationship.id).toBe(r1.relationship.id);
    expect(r2.supersededIds).toEqual([]);
    expect(r2.relationship.confidence).toBe(0.95);
    expect(r2.relationship.sourceMessageId).toBe('msg-updated');

    const neighbors = em.getEntityNeighbors('default', chatId, 'عمر', 2, 20);
    const activeWorksAt = neighbors.relationships.filter((r) => r.relation === 'works_at');
    expect(activeWorksAt.length).toBe(1);
    expect(activeWorksAt[0]?.id).toBe(r1.relationship.id);

    store.close();
  });

  it('keeps the currently effective relationship until a scheduled future replacement begins', () => {
    const store = new MemoryStore({ dataDir: ':memory:' });
    try {
      const em = store.getEnterpriseMemoryStore();
      const scopeId = 'future-edge';
      const past = Date.now() - 10000;
      const future = Date.now() + 86400000;
      const source = em.upsertEntity({ scopeId, name: 'Person', now: past });
      const a = em.upsertEntity({ scopeId, name: 'Current', now: past });
      const b = em.upsertEntity({ scopeId, name: 'Future', now: past });
      const current = em.addRelationship({ scopeId, sourceEntityId: source.id, targetEntityId: a.id, relation: 'works_at', validFrom: past });
      const scheduled = em.addRelationship({ scopeId, sourceEntityId: source.id, targetEntityId: b.id, relation: 'works_at', validFrom: future });
      expect(em.getEntityNeighbors('default', scopeId, 'Person').relationships.map(r => r.id)).toEqual([current.id]);
      expect(em.getEntityNeighbors('default', scopeId, 'Person', 2, 30, future).relationships.map(r => r.id)).toEqual([scheduled.id]);
    } finally { store.close(); }
  });

  it('reuses an identical historical assertion on redelivery', () => {
    const store = new MemoryStore({ dataDir: ':memory:' });
    try {
      const em = store.getEnterpriseMemoryStore();
      const scopeId = 'retry-history';
      const source = em.upsertEntity({ scopeId, name: 'Person', now: 100 });
      const a = em.upsertEntity({ scopeId, name: 'Old', now: 100 });
      const b = em.upsertEntity({ scopeId, name: 'New', now: 100 });
      em.addRelationship({ scopeId, sourceEntityId: source.id, targetEntityId: b.id, relation: 'works_at', validFrom: 300 });
      const input = { scopeId, sourceEntityId: source.id, targetEntityId: a.id, relation: 'works_at', validFrom: 100, sourceMessageId: 'event-1' };
      const first = em.addRelationship(input);
      expect(em.addRelationship(input).id).toBe(first.id);
      expect(em.getEntityNeighbors('default', scopeId, 'Person', 2, 30, 200).relationships.map(r => r.id)).toEqual([first.id]);
    } finally { store.close(); }
  });

  it('handles backdated validFrom safely without inverted intervals and rejects non-finite validFrom', () => {
    const store = new MemoryStore({ dataDir: ':memory:' });
    const em = store.getEnterpriseMemoryStore();
    const chatId = '201011110012@s.whatsapp.net';
    const t0 = 1_700_000_000_000;
    const t2 = 1_700_000_020_000;

    const person = em.upsertEntity({ scopeId: chatId, name: 'ليلى', entityType: 'person', now: t0 });
    const oldOrg = em.upsertEntity({ scopeId: chatId, name: 'الشركة القديمة', entityType: 'org', now: t0 });
    const newOrg = em.upsertEntity({ scopeId: chatId, name: 'الشركة الحديثة', entityType: 'org', now: t2 });

    const activeNew = em.resolveAndUpsertRelationship({
      scopeId: chatId,
      sourceEntityId: person.id,
      targetEntityId: newOrg.id,
      relation: 'works_at',
      validFrom: t2,
    });

    // Insert backdated historical relationship (t0 < t2)
    const backdated = em.resolveAndUpsertRelationship({
      scopeId: chatId,
      sourceEntityId: person.id,
      targetEntityId: oldOrg.id,
      relation: 'works_at',
      validFrom: t0,
    });

    expect(backdated.supersededIds).toEqual([]);
    expect(backdated.relationship.isValid).toBe(false);
    expect(backdated.relationship.validFrom).toBe(t0);
    expect(backdated.relationship.validUntil).toBe(t2);
    expect(backdated.relationship.invalidatedAt).toBe(t2);
    expect(backdated.relationship.supersededBy).toBe(activeNew.relationship.id);
    expect(backdated.relationship.validFrom).toBeLessThanOrEqual(required(backdated.relationship.validUntil));

    // Newer active edge remains active
    const current = em.getEntityNeighbors('default', chatId, 'ليلى', 2, 20);
    expect(current.relationships.length).toBe(1);
    expect(current.relationships[0]?.id).toBe(activeNew.relationship.id);

    // Non-finite validFrom fails closed
    expect(() =>
      em.resolveAndUpsertRelationship({
        scopeId: chatId,
        sourceEntityId: person.id,
        targetEntityId: oldOrg.id,
        relation: 'works_at',
        validFrom: Number.NaN,
      })
    ).toThrow();
    expect(() =>
      em.resolveAndUpsertRelationship({
        scopeId: chatId,
        sourceEntityId: person.id,
        targetEntityId: oldOrg.id,
        relation: 'works_at',
        validFrom: Number.POSITIVE_INFINITY,
      })
    ).toThrow();

    store.close();
  });

  it('supersedes only replacesTargetEntityId on non-exclusive relations while keeping other targets active', () => {
    const store = new MemoryStore({ dataDir: ':memory:' });
    const em = store.getEnterpriseMemoryStore();
    const chatId = '201011110013@s.whatsapp.net';
    const t1 = 1_700_000_001_000;
    const t2 = 1_700_000_002_000;

    const person = em.upsertEntity({ scopeId: chatId, name: 'طارق', entityType: 'person', now: t1 });
    const org1 = em.upsertEntity({ scopeId: chatId, name: 'ألفا', entityType: 'org', now: t1 });
    const org2 = em.upsertEntity({ scopeId: chatId, name: 'بيتا', entityType: 'org', now: t1 });
    const org3 = em.upsertEntity({ scopeId: chatId, name: 'جاما', entityType: 'org', now: t2 });

    const r1 = em.resolveAndUpsertRelationship({
      scopeId: chatId,
      sourceEntityId: person.id,
      targetEntityId: org1.id,
      relation: 'advises',
      validFrom: t1,
    });
    const r2 = em.resolveAndUpsertRelationship({
      scopeId: chatId,
      sourceEntityId: person.id,
      targetEntityId: org2.id,
      relation: 'advises',
      validFrom: t1,
    });

    const r3 = em.resolveAndUpsertRelationship({
      scopeId: chatId,
      sourceEntityId: person.id,
      targetEntityId: org3.id,
      relation: 'advises',
      replacesTargetEntityId: org1.id,
      validFrom: t2,
    });

    expect(r3.supersededIds).toEqual([r1.relationship.id]);

    const current = em.getEntityNeighbors('default', chatId, 'طارق', 2, 20);
    const activeTargetIds = current.relationships.map((r) => r.targetEntityId).toSorted();
    expect(activeTargetIds).toEqual([org2.id, org3.id].toSorted());
    expect(current.relationships.some((r) => r.id === r2.relationship.id)).toBe(true);

    store.close();
  });

  it('rejects empty and credential-bearing relation values fail-closed', () => {
    const store = new MemoryStore({ dataDir: ':memory:' });
    const em = store.getEnterpriseMemoryStore();
    const chatId = '201011110014@s.whatsapp.net';
    const dummySecret = ['sk', 'live', '445566778899001122'].join('-');

    const a = em.upsertEntity({ scopeId: chatId, name: 'منى', entityType: 'person' });
    const b = em.upsertEntity({ scopeId: chatId, name: 'حساب', entityType: 'concept' });

    expect(() =>
      em.resolveAndUpsertRelationship({
        scopeId: chatId,
        sourceEntityId: a.id,
        targetEntityId: b.id,
        relation: '   ',
      })
    ).toThrow();

    expect(() =>
      em.resolveAndUpsertRelationship({
        scopeId: chatId,
        sourceEntityId: a.id,
        targetEntityId: b.id,
        relation: `uses ${dummySecret}`,
      })
    ).toThrow();

    expect(() =>
      em.resolveAndUpsertRelationship({
        scopeId: chatId,
        sourceEntityId: a.id,
        targetEntityId: b.id,
        relation: 'my password is secret123',
      })
    ).toThrow();

    const current = em.getEntityNeighbors('default', chatId, 'منى', 2, 20);
    expect(current.relationships.length).toBe(0);

    store.close();
  });

  it('enforces strict asOf time-travel (created_at <= asOf, valid interval, non-finite throw) across store and PointInTimeMemoryView', () => {
    const t1 = 1_700_000_001_000;
    const t2 = 1_700_000_002_000;
    const t3 = 1_700_000_003_000;
    const clock = spyOn(Date, 'now').mockReturnValue(t1);
    const store = new MemoryStore({ dataDir: ':memory:' });
    try {
      const em = store.getEnterpriseMemoryStore();
      const chatId = '201011110015@s.whatsapp.net';

      const person = em.upsertEntity({ scopeId: chatId, name: 'خالد', entityType: 'person', now: t1 });
      const org1 = em.upsertEntity({ scopeId: chatId, name: 'شركة البداية', entityType: 'org', now: t1 });
      const rel1 = em.resolveAndUpsertRelationship({
        scopeId: chatId,
        sourceEntityId: person.id,
        targetEntityId: org1.id,
        relation: 'works_at',
        validFrom: t1,
      });

      clock.mockReturnValue(t2);
      const org2 = em.upsertEntity({ scopeId: chatId, name: 'شركة التطور', entityType: 'org', now: t2 });
      const rel2 = em.resolveAndUpsertRelationship({
        scopeId: chatId,
        sourceEntityId: person.id,
        targetEntityId: org2.id,
        relation: 'works_at',
        validFrom: t2,
      });

      clock.mockReturnValue(t3);
      const futureOrg = em.upsertEntity({ scopeId: chatId, name: 'شركة الغد', entityType: 'org', now: t3 });
      em.resolveAndUpsertRelationship({
        scopeId: chatId,
        sourceEntityId: person.id,
        targetEntityId: futureOrg.id,
        relation: 'advises',
        validFrom: t3,
      });

      // At t1: only person & org1 exist, and rel1 is valid
      const snapT1 = store.getMemoryGraphNeighbors('default', chatId, 'خالد', 2, 20, t1);
      expect(snapT1.entities.map((e) => e.id).toSorted()).toEqual([person.id, org1.id].toSorted());
      expect(snapT1.relationships.map((r) => r.id)).toEqual([rel1.relationship.id]);

      // At t2: org2 exists, futureOrg does NOT exist, rel2 is valid and rel1 is superseded
      const snapT2 = store.getMemoryGraphNeighbors('default', chatId, 'خالد', 2, 20, t2);
      expect(snapT2.entities.some((e) => e.id === futureOrg.id)).toBe(false);
      expect(snapT2.relationships.map((r) => r.id)).toEqual([rel2.relationship.id]);

      // Direct non-finite asOf throws fail-closed
      expect(() => em.getEntityNeighbors('default', chatId, 'خالد', 2, 20, Number.NaN)).toThrow();
      expect(() => store.getMemoryGraphNeighbors('default', chatId, 'خالد', 2, 20, Number.POSITIVE_INFINITY)).toThrow();

      // Point-in-Time view enforces asOfTimestamp and clamps later caller asOf
      const pitView = createPointInTimeMemoryView(store, t1);
      const pitSnap = pitView.getMemoryGraphNeighbors('default', chatId, 'خالد', 2, 20);
      expect(pitSnap.entities.map((e) => e.id).toSorted()).toEqual([person.id, org1.id].toSorted());
      expect(pitSnap.relationships.map((r) => r.id)).toEqual([rel1.relationship.id]);

      const clampedSnap = pitView.getMemoryGraphNeighbors('default', chatId, 'خالد', 2, 20, t3);
      expect(clampedSnap.entities.map((e) => e.id).toSorted()).toEqual([person.id, org1.id].toSorted());
      expect(clampedSnap.relationships.map((r) => r.id)).toEqual([rel1.relationship.id]);

      expect(() => pitView.getMemoryGraphNeighbors('default', chatId, 'خالد', 2, 20, Number.NaN)).toThrow();

    } finally { store.close(); clock.mockRestore(); }
  });
});
