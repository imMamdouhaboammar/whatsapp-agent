import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

// #928: generic metadata-driven rendering of a settings group from the registry alone.
const uiRoot = fileURLToPath(new URL('..', import.meta.url));
const vite = await createServer({ root: uiRoot, configFile: false, server: { middlewareMode: true }, appType: 'custom' });
after(async () => { await vite.close(); });

const { LocaleProvider } = await vite.ssrLoadModule('/src/i18n.tsx');
const { RegistrySettingsGroupView } = await vite.ssrLoadModule('/src/components/RegistrySettingsPanel.tsx');

const group = {
  id: 'custom_group',
  label: { en: 'Scheduling defaults', ar: 'إعدادات الجدولة' },
  description: { en: 'Rendered purely from metadata', ar: 'تُعرض مباشرة من بيانات السجل' },
};

const settings = [
  {
    definition: {
      key: 'custom.enabled',
      group: 'custom_group',
      type: 'boolean',
      defaultValue: true,
      label: { en: 'Auto reminders', ar: 'تذكيرات تلقائية' },
      description: { en: 'Enable reminder sends', ar: 'تفعيل إرسال التذكيرات' },
    },
    resolved: { key: 'custom.enabled', value: false, source: 'business', locked: false },
  },
  {
    definition: {
      key: 'custom.leadMinutes',
      group: 'custom_group',
      type: 'integer',
      defaultValue: 60,
      min: 5,
      max: 1440,
      label: { en: 'Lead time (min)', ar: 'المهلة (دقيقة)' },
      description: { en: 'Minutes before booking', ar: 'دقائق قبل الموعد' },
    },
    resolved: { key: 'custom.leadMinutes', value: 30, source: 'business', locked: true },
  },
  {
    definition: {
      key: 'custom.window',
      group: 'custom_group',
      type: 'enum',
      defaultValue: 'daily',
      options: [
        { value: 'daily', label: { en: 'Daily', ar: 'يومي' } },
        { value: 'monthly', label: { en: 'Monthly', ar: 'شهري' } },
      ],
      label: { en: 'Window', ar: 'الفترة' },
      description: { en: 'Counting window', ar: 'فترة الحساب' },
    },
    resolved: { key: 'custom.window', value: 'daily', source: 'default', locked: false },
  },
  {
    definition: {
      key: 'custom.timezone',
      group: 'custom_group',
      type: 'string',
      defaultValue: 'Africa/Cairo',
      maxLength: 64,
      label: { en: 'Timezone', ar: 'المنطقة الزمنية' },
      description: { en: 'IANA timezone name', ar: 'اسم المنطقة الزمنية' },
    },
    resolved: { key: 'custom.timezone', value: 'Africa/Cairo', source: 'default', locked: false },
  },
];

const render = (language) => renderToStaticMarkup(
  React.createElement(LocaleProvider, { initial: language },
    React.createElement(RegistrySettingsGroupView, {
      group,
      settings,
      busyKey: null,
      onUpdate: () => {},
      onReset: () => {},
    })),
);

void test('renders arbitrary registry group controls from metadata in English', () => {
  const html = render('en');
  assert.match(html, /Scheduling defaults/);
  assert.match(html, /role="switch"/);
  assert.match(html, /Auto reminders/);
  assert.match(html, /type="number"[^>]*min="5"[^>]*max="1440"/);
  assert.match(html, /disabled=""/);
  assert.match(html, /Locked/);
  assert.match(html, /<option[^>]*value="monthly"[^>]*>Monthly<\/option>/);
  assert.match(html, /value="Africa\/Cairo"/);
  assert.match(html, /Business/);
  assert.match(html, /Default/);
});

void test('renders localized Arabic labels from metadata', () => {
  const html = render('ar');
  assert.match(html, /إعدادات الجدولة/);
  assert.match(html, /تذكيرات تلقائية/);
  assert.match(html, /مقفول/);
  assert.match(html, /شهري/);
});
