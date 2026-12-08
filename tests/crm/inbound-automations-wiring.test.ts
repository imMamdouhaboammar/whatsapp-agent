import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFableWhatsAppAgent } from '../../src/index';

describe('CRM Inbound Automations Runtime Wiring', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  test('executes enabled CRM automation rules on inbound message bursts', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'crm-auto-wiring-'));
    tempDirs.push(dataDir);

    const agent = await createFableWhatsAppAgent({
      dataDir,
      autoConnect: false,
      port: 0,
      capabilityModel: {
        generateContent: async () => ({ text: '{}' }),
      },
    });

    try {
      agent.coordinator.processInboundMessage = async () => ({
        decision: {
          action: 'ignore',
          shouldReply: false,
          replyText: '',
          reasoning: 'test stub',
          confidence: 1,
          intent: 'test_stub',
          sentiment: 'neutral',
          extractedFacts: [],
          simulatedDelayMs: 0,
        },
        shouldSendImmediately: false,
      });

      const crm = agent.memoryStore.getCrmStore();
      const rule = crm.createAutomation({
        name: 'Auto-tag VIP inquiries',
        trigger: { type: 'keyword_contains', keywords: ['vip'] },
        actions: [
          { type: 'add_tag', tagName: 'vip' },
          { type: 'set_stage', stage: 'qualified' },
          { type: 'set_agent_mode', mode: 'human' },
        ],
        enabled: true,
      });

      const chatId = '201001112233@s.whatsapp.net';
      agent.burstAccumulator.push({
        id: 'msg-auto-1',
        chatId,
        sender: chatId,
        senderName: 'Test Lead',
        text: 'Hello, I need vip pricing details',
        timestamp: Date.now(),
        isFromMe: false,
        type: 'text',
      });

      await agent.burstAccumulator.flush(chatId);

      const tags = crm.getContactTags(chatId);
      expect(tags.some((tag) => tag.name === 'vip')).toBe(true);
      expect(agent.memoryStore.getDossier(chatId)?.stage).toBe('qualified');

      const updatedRule = crm.listAutomations().find((r) => r.id === rule.id);
      expect(updatedRule?.runCount).toBe(1);
    } finally {
      await agent.shutdown();
    }
  });
});
