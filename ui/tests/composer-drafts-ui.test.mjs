import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

const uiRoot = fileURLToPath(new URL('..', import.meta.url));
const vite = await createServer({ root: uiRoot, configFile: false, server: { middlewareMode: true }, appType: 'custom' });
after(async () => { await vite.close(); });

const { LocaleProvider } = await vite.ssrLoadModule('/src/i18n.tsx');
const { ChatThread } = await vite.ssrLoadModule('/src/components/ChatThread.tsx');
const {
  clearDraftAfterSend,
  createSendLock,
  emptyDrafts,
  getDraft,
  stashDraft,
} = await vite.ssrLoadModule('/src/lib/composer-drafts.ts');

const noop = () => {};
const chatA = { id: 'chat-a', name: 'Alice', phoneNumber: '+201001112233', agentMode: 'copilot', unreadCount: 0, isGroup: false };
const chatB = { id: 'chat-b', name: 'Bob', phoneNumber: '+201004445566', agentMode: 'copilot', unreadCount: 0, isGroup: false };

function renderThread(chat, initialDraft) {
  return renderToStaticMarkup(
    React.createElement(
      LocaleProvider,
      { initial: 'en' },
      React.createElement(ChatThread, {
        chat,
        messages: [],
        initialDraft,
        onSendMessage: async () => {},
        onRetrySendIntent: async () => {},
        onSendReaction: async () => {},
        onChangeMode: async () => {},
        onBack: noop,
        onOpenInspector: noop,
      }),
    ),
  );
}

await test('ChatThread restores exact initialDraft on switch away and back', () => {
  let drafts = emptyDrafts();
  drafts = stashDraft(drafts, chatA.id, '  Exact draft for Alice  ');
  drafts = stashDraft(drafts, chatB.id, '   \n  ');

  const htmlA = renderThread(chatA, getDraft(drafts, chatA.id));
  const htmlB = renderThread(chatB, getDraft(drafts, chatB.id));
  assert.match(htmlA, /<textarea[^>]*>  Exact draft for Alice  <\/textarea>/);
  assert.match(htmlB, /<textarea[^>]*><\/textarea>/);

  // Returning to A still renders the exact draft.
  const htmlAReturn = renderThread(chatA, getDraft(drafts, chatA.id));
  assert.match(htmlAReturn, /<textarea[^>]*>  Exact draft for Alice  <\/textarea>/);

  // After A's send completes while viewing B, returning to A is empty.
  drafts = clearDraftAfterSend(drafts, chatA.id, 'Exact draft for Alice');
  const htmlAAfterSend = renderThread(chatA, getDraft(drafts, chatA.id));
  assert.match(htmlAAfterSend, /<textarea[^>]*><\/textarea>/);
});

await test('double-Enter / double-click send lock lets only one in-flight send through', async () => {
  const lock = createSendLock();
  let calls = 0;
  let resolveSend;
  const inflight = new Promise((resolve) => { resolveSend = resolve; });

  const attemptSend = async (chatId) => {
    if (!lock.tryAcquire(chatId)) return false;
    try {
      calls += 1;
      await inflight;
      return true;
    } finally {
      lock.release(chatId);
    }
  };

  const first = attemptSend(chatA.id);
  const second = attemptSend(chatA.id);
  assert.equal(await second, false);
  assert.equal(calls, 1);

  resolveSend();
  assert.equal(await first, true);
  assert.equal(lock.isLocked(chatA.id), false);
});

await test('composer draft module stays in-memory only with zero persistence or logging', () => {
  const source = readFileSync(new URL('../src/lib/composer-drafts.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /localStorage|sessionStorage|indexedDB|fetch\(|console\./);
});

await test('DashboardCockpit and ChatThread wire composer drafts and send lock without leaking drafts', () => {
  const cockpit = readFileSync(new URL('../src/components/DashboardCockpit.tsx', import.meta.url), 'utf8');
  const thread = readFileSync(new URL('../src/components/ChatThread.tsx', import.meta.url), 'utf8');

  assert.match(cockpit, /stashDraft/);
  assert.match(cockpit, /clearDraftAfterSend/);
  assert.match(cockpit, /dropDraft/);
  assert.match(cockpit, /createSendLock/);
  assert.match(cockpit, /initialDraft=/);
  assert.match(cockpit, /onDraftChange=/);
  assert.match(cockpit, /sendLock=/);
  assert.match(thread, /useComposerDraft/);
});
