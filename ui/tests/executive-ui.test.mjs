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
const { ExecutiveRoomPanel } = await vite.ssrLoadModule('/src/components/team-coordinator/ExecutiveRoomPanel.tsx');
const { MemoryLibraryPanel } = await vite.ssrLoadModule('/src/components/team-coordinator/MemoryLibraryPanel.tsx');

function render(Component, props, language = 'en') {
  return renderToStaticMarkup(createElement(LocaleProvider, { initial: language }, createElement(Component, props)));
}

await test('ExecutiveRoomPanel renders room health, membership epoch, and RTL support (TC25)', () => {
  const en = render(ExecutiveRoomPanel, {
    roomId: '120363000000000001@g.us',
    status: 'verified',
    bindingRevision: 1,
    membershipEpoch: 2,
    onReverify: async () => {},
    onRevoke: async () => {},
  }, 'en');
  const ar = render(ExecutiveRoomPanel, {
    roomId: '120363000000000001@g.us',
    status: 'verified',
    bindingRevision: 1,
    membershipEpoch: 2,
    onReverify: async () => {},
    onRevoke: async () => {},
  }, 'ar');
  assert.match(en, /dir="ltr"/);
  assert.match(ar, /dir="rtl"/);
  assert.match(en, /verified/i);
  assert.match(en, /Reverify/i);
  assert.match(ar, /غرفة القيادة التنفيذية/);
});

await test('MemoryLibraryPanel renders scoped attributed memory records with revoke action (TC25)', () => {
  const markup = render(MemoryLibraryPanel, {
    memories: [{
      memoryId: '20000000-0000-4000-8000-000000000009',
      kind: 'owner_rule',
      normalizedKey: 'pricing.review',
      content: 'Finance must review pricing before delivery',
      revision: 1,
      status: 'active',
    }],
    onRevoke: async () => {},
  });
  assert.match(markup, /Finance must review pricing before delivery/);
  assert.match(markup, /Revoke/i);
});
