import { afterEach, describe, expect, it } from 'bun:test';
import { Hono } from 'hono';
import { CeoExecutiveSettingsStore } from '../../src/agent/team-coordinator/executive/ceo-settings';
import { FollowUpAutopilot } from '../../src/agent/team-coordinator/executive/followup-autopilot';
import {
  EXECUTIVE_LOCALES, MAX_TEMPLATE_LENGTH, executiveMessages, renderTemplate, validateTemplateOverrides
} from '../../src/agent/team-coordinator/executive/message-templates';
import { registerCeoExecutiveSettingsRoutes } from '../../src/server/team-coordinator-executive-routes';

// WA-AUDIT-27 (#268): executive nudges, escalation and digest follow a locale and owner overrides.
const EMPLOYEE = '201000000001@s.whatsapp.net';
const CEO_PHONE = '201000000009';
const CEO_CHAT = `${CEO_PHONE}@s.whatsapp.net`;
const PREFIX = '/api/team-coordinator/v1/executive';

const stores: CeoExecutiveSettingsStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

function newStore(): CeoExecutiveSettingsStore {
  const store = new CeoExecutiveSettingsStore(':memory:');
  stores.push(store);
  return store;
}

/** 07:30 UTC = 09:30 Cairo, outside the default quiet hours. */
const NOW = Date.UTC(2026, 11, 11, 7, 30);

function autopilotWith(store: CeoExecutiveSettingsStore, nudgeCount = 0) {
  store.upsertFollowUpThread({ chatId: EMPLOYEE, employeeName: 'Sara', taskSummary: 'Campaign B copy', ceoChatId: CEO_CHAT, nextNudgeAt: NOW - 1000 }, NOW - 60_000);
  if (nudgeCount) store.updateFollowUpThreadState(EMPLOYEE, { nudgeCount }, NOW - 60_000);
  const sent: { chatId: string; text: string }[] = [];
  const autopilot = new FollowUpAutopilot({
    store, memoryStore: { saveDraft: () => {}, getDraftOutcome: () => 'waiting' as const }, publishSse: () => {}, now: () => NOW,
    sendDirectMessage: async (chatId, text) => { sent.push({ chatId, text }); },
  });
  return { autopilot, sent };
}

describe('executive message catalog (#268)', () => {
  it('renders every locale for nudges, escalation and digest with no unfilled placeholder', () => {
    for (const locale of EXECUTIVE_LOCALES) {
      const messages = executiveMessages(locale);
      const texts = [
        messages.nudge({ nudgeNumber: 1, employeeName: 'Sara', task: 'Copy' }),
        messages.nudge({ nudgeNumber: 2, employeeName: null, task: 'Copy' }),
        messages.nudge({ nudgeNumber: 3, employeeName: 'Sara', task: 'Copy' }),
        messages.escalation({ label: 'Sara', count: 3, task: 'Copy' }),
        messages.digest({ time: '10:00', done: ['• a'], blocked: [], waiting: ['• b', '• c'] }),
      ];
      for (const text of texts) {
        expect(text).not.toMatch(/\{[a-z]+\}/);
        expect(text).not.toContain('—');
      }
      expect(texts[0]).toContain('Sara');
      expect(texts[0]).toContain('"Copy"');
      expect(texts[3]).toContain('3');
      expect(texts[4]).toContain('10:00');
    }
  });

  it('keeps the shipped Egyptian Arabic wording as the default', () => {
    const messages = executiveMessages('ar-EG');
    expect(messages.nudge({ nudgeNumber: 1, employeeName: null, task: 'X' })).toBe('أهلاً يا بطل، طمني وصلت لإيه في "X"؟');
    expect(messages.escalation({ label: 'Sara', count: 3, task: 'X' })).toBe('🚨 تصعيد متابعة: Sara ماردش بعد 3 محاولات بخصوص "X".');
    expect(messages.digest({ time: '18:00', done: [], blocked: [], waiting: [] })).toBe([
      '📊 ملخص المتابعة اليومي (18:00):', '',
      '✅ تم إنجازه (0):', '• لا يوجد', '',
      '⚠️ متأخر / محتاج قرارك (0):', '• لا يوجد', '',
      '⏳ في الانتظار (0):', '• لا يوجد',
    ].join('\n'));
  });

  it('applies owner overrides and inserts values once, so braces in a task stay literal', () => {
    const messages = executiveMessages('en', { nudge1: 'Hey {name}, news on {task}?' });
    expect(messages.nudge({ nudgeNumber: 1, employeeName: 'Sara', task: 'Plan {name}' })).toBe('Hey Sara, news on Plan {name}?');
    expect(messages.nudge({ nudgeNumber: 2, employeeName: 'Sara', task: 'Plan' })).toContain('quick update');
    expect(renderTemplate('{a}{b}', { a: '{b}', b: 'x' })).toBe('{b}x');
  });

  it('rejects unknown templates, unknown variables and over-long text, and drops blank overrides', () => {
    expect(validateTemplateOverrides({ greeting: 'Hi' }).ok).toBe(false);
    expect(validateTemplateOverrides({ nudge1: 'Hi {count}' }).ok).toBe(false);
    expect(validateTemplateOverrides({ escalation: 'x'.repeat(MAX_TEMPLATE_LENGTH + 1) }).ok).toBe(false);
    expect(validateTemplateOverrides({ nudge1: 42 }).ok).toBe(false);
    expect(validateTemplateOverrides(['nudge1']).ok).toBe(false);
    expect(validateTemplateOverrides({ nudge1: '  ', nudge2: null, escalation: ' {label} x{count} ' }))
      .toEqual({ ok: true, overrides: { escalation: '{label} x{count}' } });
  });
});

describe('settings store and route (#268)', () => {
  it('stores the locale and overrides, and re-validates them on read', () => {
    const store = newStore();
    expect(store.getSettings().messageLocale).toBe('ar-EG');
    const saved = store.updateSettings({ messageLocale: 'ar-SA', messageTemplates: { nudge1: 'هلا {name}' } });
    expect(saved.messageLocale).toBe('ar-SA');
    expect(saved.messageTemplates).toEqual({ nudge1: 'هلا {name}' });
    expect(() => store.updateSettings({ messageLocale: 'fr' })).toThrow(/Invalid message locale/);
    expect(() => store.updateSettings({ messageTemplates: { nudge1: '{secret}' } })).toThrow(/allowed/);
    expect(store.getSettings().messageTemplates).toEqual({ nudge1: 'هلا {name}' });
    expect(store.updateSettings({ messageTemplates: {} }).messageTemplates).toEqual({});
  });

  it('answers 400 for a bad locale or template and saves nothing', async () => {
    const store = newStore();
    const app = new Hono();
    registerCeoExecutiveSettingsRoutes(app, () => true, store);
    const put = (body: unknown) => app.request(`${PREFIX}/ceo-settings`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const badLocale = await put({ messageLocale: 'fr' });
    expect(badLocale.status).toBe(400);
    expect(await badLocale.json()).toEqual({ error: 'invalid_message_locale' });
    const badTemplate = await put({ messageTemplates: { nudge1: 'Hi {phone}' } });
    expect(badTemplate.status).toBe(400);
    expect(await badTemplate.text()).toContain('invalid_message_template');
    expect(store.getSettings().updatedAt).toBe(0);
    expect((await put({ messageLocale: 'en', messageTemplates: { nudge1: 'Hi {name}' } })).status).toBe(200);
    expect(store.getSettings().messageLocale).toBe('en');
  });
});

describe('FollowUpAutopilot sends the configured wording (#268)', () => {
  it('sends an English nudge when the workspace locale is en', async () => {
    const store = newStore();
    store.updateSettings({ executionMode: 'direct', autoFollowUpEnabled: true, nudgeIntervalsMinutes: [60, 60], digestTimes: ['18:00'], timeZone: 'Africa/Cairo', messageLocale: 'en' });
    const { autopilot, sent } = autopilotWith(store);
    expect((await autopilot.tick()).nudged).toBe(1);
    expect(sent).toEqual([{ chatId: EMPLOYEE, text: 'Hi Sara, how is "Campaign B copy" going?' }]);
  });

  it('sends the owner override instead of the default nudge', async () => {
    const store = newStore();
    store.updateSettings({ executionMode: 'direct', autoFollowUpEnabled: true, nudgeIntervalsMinutes: [60, 60], digestTimes: ['18:00'], timeZone: 'Africa/Cairo', messageLocale: 'ar-SA', messageTemplates: { nudge1: 'هلا {name}، كيف "{task}"؟' } });
    const { autopilot, sent } = autopilotWith(store);
    await autopilot.tick();
    expect(sent[0]?.text).toBe('هلا Sara، كيف "Campaign B copy"؟');
  });

  it('sends the escalation notice to the CEO in the configured locale', async () => {
    const store = newStore();
    store.updateSettings({ executionMode: 'direct', autoFollowUpEnabled: true, nudgeIntervalsMinutes: [60, 60], digestTimes: ['18:00'], timeZone: 'Africa/Cairo', messageLocale: 'en' });
    const { autopilot, sent } = autopilotWith(store, 2);
    expect((await autopilot.tick()).escalated).toBe(1);
    expect(sent).toEqual([{ chatId: CEO_CHAT, text: '🚨 Follow-up escalation: Sara (+201000000001) has not replied after 2 reminders about "Campaign B copy".' }]);
  });
});
