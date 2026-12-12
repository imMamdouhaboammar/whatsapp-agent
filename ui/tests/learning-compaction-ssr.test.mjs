import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

// #319: a compaction proposal changes nothing until the owner approves it here, so the card
// shows exactly which rules go away, which wording is new, and how many stay as they are.
const uiRoot = fileURLToPath(new URL('..', import.meta.url));
const vite = await createServer({ root: uiRoot, configFile: false, server: { middlewareMode: true }, appType: 'custom' });
after(async () => { await vite.close(); });

const { LocaleProvider } = await vite.ssrLoadModule('/src/i18n.tsx');
const { CompactionProposalCard, LearningCompactionPanel } = await vite.ssrLoadModule('/src/components/LearningCompactionPanel.tsx');

const proposal = {
  id: 'cmp_1',
  createdAt: 1,
  originalRules: ['NEVER offer more than 10% discount on Gold', 'ALWAYS greet warmly', 'ALWAYS be polite'],
  proposedRules: ['NEVER offer more than 10% discount on Gold', 'ALWAYS greet warmly and politely'],
  droppedRules: ['ALWAYS greet warmly', 'ALWAYS be polite'],
};

const render = (language, element) => renderToStaticMarkup(React.createElement(LocaleProvider, { initial: language }, element));
const card = (props) => React.createElement(CompactionProposalCard, { proposal, busy: false, onDecide: () => {}, ...props });

void test('the card lists removed and new rules, the kept count, and both decisions', () => {
  const html = render('en', card());
  assert.match(html, /Proposed merge of learned rules/);
  assert.match(html, /Your current rules stay in force until you approve/);
  assert.match(html, /Removed or reworded \(2\)/);
  assert.match(html, /<li[^>]*>ALWAYS be polite<\/li>/);
  assert.match(html, /New wording \(1\)/);
  assert.match(html, /<li[^>]*>ALWAYS greet warmly and politely<\/li>/);
  assert.match(html, /1 rule stays as it is/);
  assert.match(html, />Apply merge</);
  assert.match(html, />Keep my rules</);
});

void test('the card reads in Arabic too', () => {
  const html = render('ar', card());
  assert.match(html, /اقتراح لدمج القواعد المتعلمة/);
  assert.match(html, /اعتمد الدمج/);
  assert.match(html, /خلّي القواعد زي ما هي/);
});

void test('the kept count reads naturally in Arabic and counts each rule once', () => {
  const twoKept = { ...proposal, originalRules: ['A 1', 'B 2', 'C'], proposedRules: ['A 1', 'B 2', 'D'], droppedRules: ['C'] };
  assert.match(render('ar', card({ proposal: twoKept })), /قاعدتين هيفضلوا زي ما هما/);
  const repeated = { ...proposal, originalRules: ['A 1', 'A 1', 'C'], proposedRules: ['A 1', 'A 1', 'D'], droppedRules: ['C'] };
  assert.match(render('en', card({ proposal: repeated })), /1 rule stays as it is/);
  const noneKept = { ...proposal, originalRules: ['C', 'E'], proposedRules: ['D'], droppedRules: ['C', 'E'] };
  assert.match(render('ar', card({ proposal: noneKept })), /مفيش قاعدة هتفضل زي ما هي/);
});

void test('both decisions are disabled while one is being saved', () => {
  const html = render('en', card({ busy: true }));
  assert.equal((html.match(/disabled=""/g) ?? []).length, 2);
});

void test('the panel shows nothing until a proposal is loaded', () => {
  const html = render('en', React.createElement(LearningCompactionPanel));
  assert.doesNotMatch(html, /wa-ps-compaction|wa-ps-feedback-banner/);
});

void test('the client reads the outcome even when the server answers 409 or 404', async () => {
  const { api } = await vite.ssrLoadModule('/src/api/client.ts');
  const previousFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const path = typeof url === 'string' ? url : url instanceof Request ? url.url : url.href;
    calls.push({ url: path, method: init?.method ?? 'GET' });
    if (path.endsWith('/learning/state')) return Response.json({ pendingCompaction: proposal });
    return Response.json({ status: 'stale', workbook: {} }, { status: 409 });
  };
  try {
    assert.deepEqual(await api.getPendingCompaction(), proposal);
    assert.equal(await api.resolveCompaction('cmp_1', 'approve'), 'stale');
    assert.deepEqual(calls.at(-1), { url: '/api/learning/compaction/cmp_1/approve', method: 'POST' });
  } finally {
    globalThis.fetch = previousFetch;
  }
});
