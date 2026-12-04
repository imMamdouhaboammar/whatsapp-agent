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
const { CoordinatorScopedView } = await vite.ssrLoadModule('/src/components/team-coordinator/CoordinatorScopedView.tsx');

const workspaceId = '20000000-0000-4000-8000-000000000001';
const scope = { workspaceId, sessionEpoch: 12 };

function view(verifiedScope, language = 'en') {
  return renderToStaticMarkup(createElement(LocaleProvider, { initial: language },
    createElement(CoordinatorScopedView, { verifiedScope })));
}

await test('without a valid explicit workspace/session the view starts no picker and no digest', () => {
  for (const invalid of [undefined, { ...scope, sessionEpoch: '' }, { ...scope, sessionEpoch: -1 },
    { ...scope, sessionEpoch: Infinity }, { ...scope, workspaceId: 'invalid' }]) {
    const markup = view(invalid);
    assert.match(markup, /Verified owner access required/);
    assert.doesNotMatch(markup, /Loading projects|Loading project snapshot|<select|<button/);
  }
});

await test('a verified scope only starts the real picker and never preselects a project during SSR', () => {
  const en = view(scope);
  const ar = view(scope, 'ar');
  assert.match(en, /lang="en" dir="ltr"/);
  assert.match(ar, /lang="ar" dir="rtl"/);
  assert.match(en, /Loading projects/);
  assert.match(en, /Choose a project to view its overview/);
  assert.match(ar, /اختر مشروعًا لعرض بياناته/);
  assert.doesNotMatch(en, /Loading project snapshot|Snapshot cutoff|<option/);
  assert.doesNotMatch(en, new RegExp(workspaceId));
});
