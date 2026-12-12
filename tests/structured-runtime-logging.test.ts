import { describe, expect, it, spyOn } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CeoExecutiveSettingsStore } from '../src/agent/team-coordinator/executive/ceo-settings';
import { ConflictMediator } from '../src/agent/team-coordinator/executive/conflict-mediator';

// WA-AUDIT-23 (#264): runtime errors are logged as one JSON line with level and event,
// and never carry the raw error text, which can hold phone numbers or message content.
const phone = '201555000111';
const leakyError = () => new Error(`send to ${phone}@s.whatsapp.net failed: "عايز أرجع الأوردر"`);

function parsedLines(calls: unknown[][]): Array<Record<string, unknown>> {
  return calls.map((call) => {
    expect(call).toHaveLength(1);
    const line = call[0];
    if (typeof line !== 'string') throw new Error('expected one string per log call');
    const parsed: unknown = JSON.parse(line);
    if (!parsed || typeof parsed !== 'object') throw new Error('expected a JSON object');
    return Object.fromEntries(Object.entries(parsed));
  });
}

describe('structured runtime logging (#264)', () => {
  it('logs an executive escalation failure as JSON without the phone number or message text', async () => {
    const store = new CeoExecutiveSettingsStore(':memory:');
    store.updateSettings({ ceoPhone: '+201092677269', executionMode: 'direct' });
    const thread = store.upsertFollowUpThread({
      chatId: `${phone}@s.whatsapp.net`, employeeName: 'Employee', taskSummary: 'Landing page',
      ceoChatId: '201092677269@s.whatsapp.net'
    });
    const mediator = new ConflictMediator({
      store,
      memoryStore: { getMessages: () => [] },
      geminiClient: { generateContent: async () => ({ text: JSON.stringify({ outcome: 'escalate_to_ceo', summary: 'Blocked on design' }) }) },
      sendDirectMessage: async () => { throw leakyError(); }
    });
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await mediator.mediate({ thread, employeeMessageText: 'still waiting', peerNameOrRole: 'Design', sourceMessageId: 'msg-1' });
      const lines = parsedLines(warn.mock.calls);
      const escalation = lines.find((line) => line.event === 'executive_conflict_escalation_failed');
      expect(escalation).toEqual({ error: 'Error', level: 'warn', event: 'executive_conflict_escalation_failed' });
      const raw = warn.mock.calls.flat().join('\n');
      expect(raw).not.toContain(phone);
      expect(raw).not.toContain('الأوردر');
    } finally {
      warn.mockRestore();
    }
  });

  it('keeps console calls out of runtime modules except the logger and the CLIs', () => {
    const config: unknown = JSON.parse(readFileSync(join(import.meta.dir, '..', '.oxlintrc.json'), 'utf8'));
    const text = JSON.stringify(config);
    expect(text).toContain('"files":["src/**/*.ts"],"rules":{"no-console":"error"}');
  });
});
