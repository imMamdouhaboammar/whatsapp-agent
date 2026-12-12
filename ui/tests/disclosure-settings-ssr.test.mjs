import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

// WA-AUDIT-10 (#251): the owner picks how the assistant introduces itself; the
// never-claim-human guardrail is explained and cannot be switched off.
const uiRoot = fileURLToPath(new URL('..', import.meta.url));
const vite = await createServer({ root: uiRoot, configFile: false, server: { middlewareMode: true }, appType: 'custom' });
after(async () => { await vite.close(); });

const { LocaleProvider } = await vite.ssrLoadModule('/src/i18n.tsx');
const { PersonaSettingsPage } = await vite.ssrLoadModule('/src/components/PersonaSettingsPage.tsx');

const basePersona = {
  name: 'Assistant', language: 'en', tone: 'Clear', systemPrompt: 'Help',
  rules: [], model: 'gemini-3.8-flash', minConfidence: 0.8,
  simulateTypingDelay: false, minTypingDelayMs: 200, maxTypingDelayMs: 600
};

const render = (language, persona) => {
  const previousWindow = globalThis.window;
  globalThis.window = { location: { pathname: '/settings/assistant' } };
  try {
    return renderToStaticMarkup(React.createElement(LocaleProvider, { initial: language },
      React.createElement(PersonaSettingsPage, { initialPersona: persona, personaConfigured: true, onClose: () => {}, onSave: async () => persona })));
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }
};

void test('the disclosure card defaults to off with an honest answer and states the fixed guardrail', () => {
  const html = render('en', basePersona);
  assert.match(html, /Assistant disclosure/);
  assert.match(html, /never claims to be human when someone sincerely asks/);
  assert.match(html, /<option value="off" selected="">Off<\/option>/);
  assert.match(html, /<option value="answer_honestly" selected="">/);
  assert.doesNotMatch(html, /Introduction text/);
});

void test('a saved introduction shows its text field in Arabic too', () => {
  const html = render('ar', { ...basePersona, disclosure: { mode: 'first_message', text: 'معاك مساعد المحل الآلي', identityQuestion: 'handoff_to_human' } });
  assert.match(html, /التعريف بالمساعد/);
  assert.match(html, /<option value="first_message" selected="">/);
  assert.match(html, /<option value="handoff_to_human" selected="">/);
  assert.match(html, /value="معاك مساعد المحل الآلي"/);
});

void test('#329: the emoji reactions switch is on by default and shows a saved off', () => {
  const on = render('en', basePersona);
  assert.match(on, /Emoji reactions/);
  assert.match(on, /<input id="wa-ps-reactions"[^>]*checked=""/);
  const off = render('ar', { ...basePersona, reactions: 'off' });
  assert.match(off, /ريأكشن بالإيموجي/);
  assert.doesNotMatch(off, /<input id="wa-ps-reactions"[^>]*checked=""/);
});
