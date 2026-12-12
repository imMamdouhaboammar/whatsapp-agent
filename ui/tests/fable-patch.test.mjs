import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

const uiRoot = fileURLToPath(new URL('..', import.meta.url));
const vite = await createServer({
  root: uiRoot,
  configFile: false,
  server: { middlewareMode: true },
  appType: 'custom',
});
after(async () => {
  await vite.close();
});

const { LocaleProvider } = await vite.ssrLoadModule('/src/i18n.tsx');
const { FablePatchPanel } = await vite.ssrLoadModule('/src/components/FablePatchPanel.tsx');
const { PersonaSettingsPage } = await vite.ssrLoadModule('/src/components/PersonaSettingsPage.tsx');

function render(language, component) {
  return renderToStaticMarkup(React.createElement(LocaleProvider, { initial: language }, component));
}

await test('FablePatchPanel renders export, AI generator, import preview, and rollback sections in ar and en', () => {
  const en = render('en', React.createElement(FablePatchPanel));
  const ar = render('ar', React.createElement(FablePatchPanel));

  assert.match(en, /Export &amp; share Fable-Patch/);
  assert.match(en, /Generate Fable-Patch with AI/);
  assert.match(en, /Import &amp; Dry-Run Diff Preview/);
  assert.match(en, /Rollback snapshots/);

  assert.match(ar, /تصدير ومشاركة حزمة الإعدادات/);
  assert.match(ar, /توليد إعدادات بالذكاء الاصطناعي/);
  assert.match(ar, /استيراد ومعاينة التغييرات/);
  assert.match(ar, /نقاط الاسترجاع/);
});

await test('PersonaSettingsPage renders Fable-Patch tab on /settings/patches', () => {
  const previousWindow = globalThis.window;
  try {
    globalThis.window = { location: { pathname: '/settings/patches' } };
    const html = render(
      'en',
      React.createElement(PersonaSettingsPage, {
        onClose: () => {},
        onSave: async (p) => p,
        initialPersona: {
          name: 'Test Bot',
          language: 'en',
          tone: 'Friendly',
          systemPrompt: 'Help customers',
          rules: [],
          model: 'gemini-4-neon',
          voiceName: 'Kore',
          temperature: 0.7,
          minConfidence: 0.8,
          simulateTypingDelay: true,
          minTypingDelayMs: 500,
          maxTypingDelayMs: 1500,
        },
      }),
    );

    assert.match(html, /Fable-Patch presets/);
    assert.match(html, /aria-current="page"[^>]*>Fable-Patch/);
    assert.match(html, /Download \.fable-patch\.json/);
  } finally {
    // Restore the global: bun test runs every file in one process, and a leaked
    // window makes App render its client-only loading fallback in other files.
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }
});
