import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

const root = fileURLToPath(new URL('..', import.meta.url));
const vite = await createServer({ root, configFile: false, server: { middlewareMode: true }, appType: 'custom' });
after(async () => { await vite.close(); });

const { LocaleProvider } = await vite.ssrLoadModule('/src/i18n.tsx');
const { TeamSettings } = await vite.ssrLoadModule('/src/components/team-coordinator/TeamSettings.tsx');

const projectId = '20000000-0000-4000-8000-000000000001';
const memberId = '20000000-0000-4000-8000-000000000002';

function render(Component, props, language = 'en') {
  return renderToStaticMarkup(createElement(LocaleProvider, { initial: language }, createElement(Component, props)));
}

await test('TeamSettings renders verified enrollment form, opt-out control, working hours, and RTL support (TC13)', () => {
  const members = [
    { memberId, displayName: 'Ahmed', role: 'designer', zone: 'Africa/Cairo', active: true, consentStatus: 'granted' },
  ];
  const en = render(TeamSettings, {
    projectId,
    mode: 'shadow',
    members,
    loading: false,
    error: null,
    onEnroll: async () => {},
    onRevoke: async () => {},
    onModeChange: async () => {},
  }, 'en');
  const ar = render(TeamSettings, {
    projectId,
    mode: 'shadow',
    members,
    loading: false,
    error: null,
    onEnroll: async () => {},
    onRevoke: async () => {},
    onModeChange: async () => {},
  }, 'ar');

  assert.match(en, /dir="ltr"/);
  assert.match(ar, /dir="rtl"/);
  assert.match(en, /Enroll team member/i);
  assert.match(en, /Africa\/Cairo/);
  assert.match(en, /Revoke|Opt out/i);
  assert.match(en, /Shadow/i);
  assert.match(ar, /تسجيل عضو|إضافة عضو/);
  assert.doesNotMatch(en, /productivity score|rank/i);
});

await test('TeamSettings renders empty and error states without fabricating members (TC13)', () => {
  const empty = render(TeamSettings, {
    projectId,
    mode: 'shadow',
    members: [],
    loading: false,
    error: null,
    onEnroll: async () => {},
    onRevoke: async () => {},
    onModeChange: async () => {},
  });
  const err = render(TeamSettings, {
    projectId,
    mode: 'shadow',
    members: [],
    loading: false,
    error: 'unavailable',
    onEnroll: async () => {},
    onRevoke: async () => {},
    onModeChange: async () => {},
  });
  assert.match(empty, /No enrolled members/i);
  assert.match(err, /unavailable|could not load/i);
});
