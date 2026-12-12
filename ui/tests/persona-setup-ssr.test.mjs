import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

// WA-AUDIT-09 (#252): the persona page offers dialect presets and explains why autopilot is off.
const uiRoot = fileURLToPath(new URL('..', import.meta.url));
const vite = await createServer({ root: uiRoot, configFile: false, server: { middlewareMode: true }, appType: 'custom' });
after(async () => { await vite.close(); });

const { LocaleProvider } = await vite.ssrLoadModule('/src/i18n.tsx');
const { PersonaSettingsPage } = await vite.ssrLoadModule('/src/components/PersonaSettingsPage.tsx');

const persona = {
  name: 'Assistant', language: 'ar', tone: 'Clear', systemPrompt: 'Help',
  rules: [], model: 'gemini-3.8-flash', minConfidence: 0.8,
  simulateTypingDelay: false, minTypingDelayMs: 200, maxTypingDelayMs: 600
};

const renderSettings = (personaConfigured) => {
  const previousWindow = globalThis.window;
  globalThis.window = { location: { pathname: '/settings/assistant' } };
  try {
    return renderToStaticMarkup(React.createElement(LocaleProvider, { initial: 'en' },
      React.createElement(PersonaSettingsPage, { initialPersona: persona, personaConfigured, onClose: () => {}, onSave: async () => persona })));
  } finally {
    globalThis.window = previousWindow;
  }
};

void test('a fresh install explains that autopilot waits for the saved persona and can save the defaults', () => {
  const html = renderSettings(false);
  assert.match(html, /Autopilot stays off until you review the assistant name and dialect/);
  assert.match(html, /<button[^>]*wa-ps-button-primary[^>]*>/);
  assert.doesNotMatch(html.match(/<button[^>]*wa-ps-button-primary[^>]*>/)[0], /disabled/);
});

void test('a configured install shows no setup notice', () => {
  assert.doesNotMatch(renderSettings(true), /Autopilot stays off/);
});

void test('the language field offers the four dialect presets', () => {
  const html = renderSettings(true);
  for (const value of ['ar-EG', 'ar-SA', 'ar', 'en']) assert.match(html, new RegExp(`<option value="${value}"`));
  assert.match(html, /Gulf \/ Saudi Arabic/);
});
