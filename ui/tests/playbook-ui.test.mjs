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
const { PlaybookLibraryPanel } = await vite.ssrLoadModule('/src/components/team-coordinator/PlaybookLibraryPanel.tsx');

function render(Component, props, language = 'en') {
  return renderToStaticMarkup(createElement(LocaleProvider, { initial: language }, createElement(Component, props)));
}

await test('PlaybookLibraryPanel renders published playbooks, active version, step count, and RTL support (TC32)', () => {
  const en = render(PlaybookLibraryPanel, {
    playbooks: [{
      playbookId: 'pb-1',
      slug: 'weekly-media-report',
      activeRevision: 1,
      lifecycle: 'published',
      stepCount: 1,
    }],
    onRevoke: async () => {},
  }, 'en');
  const ar = render(PlaybookLibraryPanel, {
    playbooks: [{
      playbookId: 'pb-1',
      slug: 'weekly-media-report',
      activeRevision: 1,
      lifecycle: 'published',
      stepCount: 1,
    }],
    onRevoke: async () => {},
  }, 'ar');

  assert.match(en, /dir="ltr"/);
  assert.match(ar, /dir="rtl"/);
  assert.match(en, /weekly-media-report/);
  assert.match(en, /published/i);
  assert.match(en,/1 steps/);
  assert.match(ar, /مكتبة الإجراءات/);
});
