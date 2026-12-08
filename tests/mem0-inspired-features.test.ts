import { describe, expect, it } from 'bun:test';
import { ActionJournal, ToolRegistry } from '../src/agent/tools';
import { registerContextHarnessTools } from '../src/agent/context-harness-tools';
import { stripReservedIdentityKeys } from '../src/domain/enterprise-memory';
import { isRecord } from '../src/domain/sqlite-values';
import { MemoryStore } from '../src/domain/memory-store';
import { contextDbTools } from '../src/mcp/tools/context-db';

describe('Mem0-Inspired Memory Provenance, Batching & Federated Retrieval', () => {
  it('records immutable ADD -> UPDATE -> DELETE provenance events with actor/run metadata', async () => {
    const store = new MemoryStore({ dataDir: ':memory:' });
    const chatId = '201011111111@s.whatsapp.net';

    const added = await store.consolidateMemory(
      {
        brandId: 'brand-a',
        scope: 'contact',
        scopeId: chatId,
        actorId: 'moderator-1',
        role: 'assistant',
        runId: 'run-101',
        text: 'Customer delivery city is Cairo',
        sourceMessageId: 'msg-1',
      },
      { now: 1_000_000 }
    );
    expect(added.action).toBe('ADD');
    expect(added.targetId).toBeDefined();
    const memId = added.targetId ?? '';

    const updated = await store.consolidateMemory(
      {
        brandId: 'brand-a',
        scope: 'contact',
        scopeId: chatId,
        actorId: 'moderator-2',
        role: 'assistant',
        runId: 'run-102',
        text: 'Customer delivery city is Alexandria',
        sourceMessageId: 'msg-2',
      },
      { now: 2_000_000 }
    );
    expect(updated.action).toBe('UPDATE');
    expect(updated.targetId).toBe(memId);

    const deleted = store.getEnterpriseMemoryStore().deleteMemory(
      'brand-a',
      'contact',
      chatId,
      memId,
      3_000_000,
      'owner-1',
      'Customer requested erasure'
    );
    expect(deleted).toBe(true);

    const history = store.getEnterpriseMemoryHistory({
      brandId: 'brand-a',
      scope: 'contact',
      scopeId: chatId,
      memoryId: memId,
    });
    expect(history.length).toBe(3);
    expect(history[0]?.event).toBe('ADD');
    expect(history[0]?.newText).toBe('Customer delivery city is Cairo');
    expect(history[0]?.runId).toBe('run-101');
    expect(history[1]?.event).toBe('UPDATE');
    expect(history[1]?.oldText).toBe('Customer delivery city is Cairo');
    expect(history[1]?.newText).toBe('Customer delivery city is Alexandria');
    expect(history[1]?.actorId).toBe('moderator-2');
    expect(history[2]?.event).toBe('DELETE');
    expect(history[2]?.oldText).toBe('Customer delivery city is Alexandria');
    expect(history[2]?.reason).toBe('Customer requested erasure');

    store.close();
  });

  it('strips reserved identity keys from caller metadata to enforce scope isolation', async () => {
    const cleaned = stripReservedIdentityKeys({
      brandId: 'evil-brand',
      scope: 'brand',
      scopeId: 'other-tenant',
      agentId: 'spoofed-agent',
      runId: 'spoofed-run',
      channel: 'whatsapp',
    });
    expect(cleaned).toEqual({ channel: 'whatsapp' });

    const store = new MemoryStore({ dataDir: ':memory:' });
    const res = await store.consolidateMemory({
      brandId: 'brand-safe',
      scope: 'contact',
      scopeId: 'chat-safe',
      text: 'Prefers evening callbacks',
      metadata: {
        brandId: 'evil-brand',
        scopeId: 'other-chat',
        source: 'inbound',
      },
    });
    expect(res.memory?.brandId).toBe('brand-safe');
    expect(res.memory?.scopeId).toBe('chat-safe');
    expect(res.memory?.metadata).toEqual({ source: 'inbound' });
    expect(store.getEnterpriseMemories({ brandId: 'evil-brand', scopeId: 'other-chat' }).length).toBe(0);
    store.close();
  });

  it('preserves complementary mid-band facts instead of blindly overwriting them', async () => {
    const store = new MemoryStore({ dataDir: ':memory:' });
    const chatId = '201022222222@s.whatsapp.net';

    const first = await store.consolidateMemory({
      scopeId: chatId,
      text: 'Customer prefers WhatsApp messages for updates',
    });
    expect(first.action).toBe('ADD');

    const second = await store.consolidateMemory({
      scopeId: chatId,
      text: 'Customer prefers Arabic messages for updates',
    });
    expect(second.action).toBe('ADD');

    const all = store.getEnterpriseMemories({ scopeId: chatId });
    expect(all.length).toBe(2);
    store.close();
  });

  it('maps candidate UUIDs to integer indices for AUDNResolver and falls back safely if resolver throws', async () => {
    const store = new MemoryStore({ dataDir: ':memory:' });
    const chatId = '201033333333@s.whatsapp.net';

    const initial = await store.consolidateMemory({
      scopeId: chatId,
      text: 'Customer prefers morning delivery in Cairo',
    });
    expect(initial.action).toBe('ADD');

    let seenCandidateIds: string[] = [];
    const resolved = await store.consolidateMemory(
      {
        scopeId: chatId,
        text: 'Customer prefers afternoon delivery in Cairo',
      },
      {
        resolver: async (_newFact, candidates) => {
          seenCandidateIds = candidates.map((c) => c.id);
          return {
            action: 'UPDATE',
            targetId: '0',
            mergedText: 'Customer prefers afternoon delivery in Cairo',
            reason: 'Updated delivery window',
          };
        },
      }
    );
    expect(seenCandidateIds).toEqual(['0']);
    expect(resolved.action).toBe('UPDATE');
    expect(initial.targetId).toBeDefined();
    if (initial.targetId) {
      expect(resolved.targetId).toBe(initial.targetId);
    }

    const fallback = await store.consolidateMemory(
      {
        scopeId: chatId,
        text: 'Customer does not prefer afternoon delivery in Cairo',
      },
      {
        resolver: async () => {
          throw new Error('LLM timeout');
        },
      }
    );
    expect(fallback.action).toBe('UPDATE');
    expect(fallback.usedLlm).toBe(false);
    store.close();
  });

  it('deduplicates intra-batch facts in consolidateMemoryBatch', async () => {
    const store = new MemoryStore({ dataDir: ':memory:' });
    const chatId = '201044444444@s.whatsapp.net';

    const batch = await store.consolidateMemoryBatch([
      { scopeId: chatId, text: 'أحب القهوة العربية' },
      { scopeId: chatId, text: 'احب القهـوه العربـيه' },
      { scopeId: chatId, text: 'Customer lives in Maadi' },
    ]);

    expect(batch.added).toBe(2);
    expect(batch.noop).toBe(1);
    expect(store.getEnterpriseMemories({ scopeId: chatId }).length).toBe(2);
    store.close();
  });

  it('caches vector embeddings in SQLite to avoid redundant embedder calls on repeated searches', async () => {
    const store = new MemoryStore({ dataDir: ':memory:' });
    const chatId = '201055555555@s.whatsapp.net';

    await store.consolidateMemory({ scopeId: chatId, text: 'VIP customer prefers express courier' });

    const embeddedTexts: string[] = [];
    const embedder = async (text: string): Promise<number[]> => {
      embeddedTexts.push(text);
      return text.includes('express') || text.includes('courier') ? [1, 0] : [0, 1];
    };

    const firstHits = await store.searchEnterpriseMemory({
      scopeId: chatId,
      query: 'express courier',
      embedder,
    });
    expect(firstHits.length).toBe(1);
    expect(embeddedTexts.length).toBe(2); // 1 query + 1 record

    const secondHits = await store.searchEnterpriseMemory({
      scopeId: chatId,
      query: 'express courier',
      embedder,
    });
    expect(secondHits.length).toBe(1);
    expect(embeddedTexts.length).toBe(3); // 1 query only; record came from memory_embeddings cache!
    store.close();
  });

  it('executes federated multi-scope search with brand isolation and records procedural memories', async () => {
    const store = new MemoryStore({ dataDir: ':memory:' });
    const chatId = '201066666666@s.whatsapp.net';

    await store.consolidateMemory({
      brandId: 'brand-x',
      scope: 'contact',
      scopeId: chatId,
      text: 'Customer requested invoice PDF for order 9001',
    });
    await store.recordProceduralMemory({
      brandId: 'brand-x',
      scope: 'agent',
      scopeId: 'sales-copilot',
      actorId: 'sales-copilot',
      runId: 'run-55',
      title: 'Send invoice PDF workflow',
      steps: ['Verify order 9001', 'Generate PDF', 'Send on WhatsApp'],
      outcome: 'Delivered successfully',
    });
    await store.consolidateMemory({
      brandId: 'brand-other',
      scope: 'brand',
      scopeId: 'global',
      text: 'Other brand secret order 9001 rule',
    });

    const federated = await store.searchEnterpriseMemoryFederated({
      brandId: 'brand-x',
      query: 'invoice PDF order 9001',
      targets: [
        { scope: 'contact', scopeId: chatId, weight: 1.2 },
        { scope: 'agent', scopeId: 'sales-copilot', weight: 1.0 },
      ],
    });

    expect(federated.length).toBe(2);
    expect(federated.every((r) => r.record.brandId === 'brand-x')).toBe(true);
    expect(federated.some((r) => r.originScope === 'contact')).toBe(true);
    expect(federated.some((r) => r.originScope === 'agent' && r.record.category === 'procedure')).toBe(true);
    store.close();
  });

  it('exposes memory_history and memory_search_federated via ToolRegistry and MCP tools', async () => {
    const store = new MemoryStore({ dataDir: ':memory:' });
    const chatId = '201077777777@s.whatsapp.net';
    await store.consolidateMemory({
      brandId: 'default',
      scope: 'contact',
      scopeId: chatId,
      text: 'Prefers Friday delivery',
    });

    const journal = new ActionJournal({ dbPath: ':memory:' });
    const wf = journal.createWorkflow({ brandId: 'default', contactId: chatId, goal: 'Inspect memory' });
    const registry = new ToolRegistry(journal);
    registerContextHarnessTools(registry, 'default', { memoryStore: store });
    const names = registry.list('default').map((t) => t.name);
    expect(names).toContain('context.memory_history');
    expect(names).toContain('context.memory_search_federated');

    const historyRes = await registry.run({
      brandId: 'default',
      workflowId: wf.workflow_id,
      idempotencyKey: 'hist-1',
      toolName: 'context.memory_history',
      input: { scope: 'contact', scopeId: chatId },
    });
    expect(historyRes.status).toBe('confirmed');
    expect(isRecord(historyRes.output) ? historyRes.output.total : undefined).toBe(1);

    const fedRes = await registry.run({
      brandId: 'default',
      workflowId: wf.workflow_id,
      idempotencyKey: 'fed-1',
      toolName: 'context.memory_search_federated',
      input: { query: 'Friday delivery', targets: [{ scope: 'contact', scopeId: chatId }] },
    });
    expect(fedRes.status).toBe('confirmed');
    expect(isRecord(fedRes.output) ? fedRes.output.total : undefined).toBe(1);

    const mcpHistory = contextDbTools.find((t) => t.name === 'whatsapp_memory_history');
    const mcpFederated = contextDbTools.find((t) => t.name === 'whatsapp_memory_search_federated');
    expect(mcpHistory).toBeDefined();
    expect(mcpFederated).toBeDefined();
    journal.close();

    store.close();
  });
});
