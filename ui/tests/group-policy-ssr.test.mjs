import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

// #292: a group chat shows when the assistant may speak there; a direct chat does not.
const uiRoot = fileURLToPath(new URL('..', import.meta.url));
const vite = await createServer({ root: uiRoot, configFile: false, server: { middlewareMode: true }, appType: 'custom' });
after(async () => { await vite.close(); });

const { LocaleProvider } = await vite.ssrLoadModule('/src/i18n.tsx');
const { ChatThread } = await vite.ssrLoadModule('/src/components/ChatThread.tsx');
const noop = async () => {};
const render = (language, chat) => renderToStaticMarkup(React.createElement(
  LocaleProvider, { initial: language },
  React.createElement(ChatThread, {
    chat, messages: [], onSendMessage: noop, onRetrySendIntent: noop, onSendReaction: noop,
    onChangeMode: noop, onChangeGroupPolicy: noop, onBack: () => {}, onOpenInspector: () => {},
  }),
));

const group = {
  id: '120363000000000001@g.us', name: 'Shop team', unreadCount: 0, isGroup: true, agentMode: 'autopilot', groupPolicy: 'mentions_only',
};

await test('a group chat shows its reply rule in both languages', () => {
  assert.match(render('en', group), /When to reply in this group: Only when mentioned/);
  assert.match(render('ar', group), /الرد في المجموعة: لما حد يذكرني بس/);
});

await test('a group seen before the rule existed shows that it replies to every message', () => {
  assert.match(render('en', { ...group, groupPolicy: undefined }), /When to reply in this group: Every message/);
});

await test('a direct chat has no group reply rule', () => {
  assert.doesNotMatch(render('en', { ...group, id: '201000000000@s.whatsapp.net', isGroup: false }), /When to reply in this group/);
});
