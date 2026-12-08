import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
const vite=await createServer({root:fileURLToPath(new URL('..',import.meta.url)),configFile:false,server:{middlewareMode:true},appType:'custom'});
after(()=>vite.close());
const {LocaleProvider}=await vite.ssrLoadModule('/src/i18n.tsx');
const studio=await vite.ssrLoadModule('/src/components/BroadcastPage.tsx');
const validation=await vite.ssrLoadModule('/src/components/broadcast-validation.ts');
void test('campaign presets and navigation expose safe controls',()=>{
 const html=renderToStaticMarkup(React.createElement(LocaleProvider,{initial:'en'},React.createElement(studio.BroadcastPage,{onClose:()=>{}})));
 assert.match(html,/aria-label="Campaign progress"/);
 assert.match(html,/aria-controls="broadcast-history-list"/);
 assert.match(html,/<output[^>]*>Loading…<\/output>/);
});
void test('send window rejects invalid duration and time zone',()=>{
 assert.equal(validation.isSendWindowValid(120,true,'Africa/Cairo'),true);
 assert.equal(validation.isSendWindowValid(120,true,'Not/AZone'),false);
 assert.equal(validation.isSendWindowValid(120,false,''),true);
 for(const n of [0,1441,1.5,NaN]) assert.equal(validation.isSendWindowValid(n,false,''),false);
});
void test('media validation requires an actual HTTPS host and no embedded credentials',()=>{
 for(const url of ['https://','http://example.com','https://user:pass@example.com/a']) assert.equal(validation.isHttpsMediaUrl(url),false);
 assert.equal(validation.isHttpsMediaUrl('https://example.com/a.pdf'),true);
});
void test('recipient review follows the server campaign and recipient state boundary',()=>{
 assert.equal(validation.canEditRecipient('draft','approved'),true);
 assert.equal(validation.canEditRecipient('paused','draft'),true);
 assert.equal(validation.canEditRecipient('running','draft'),false);
 assert.equal(validation.canEditRecipient('cancelled','approved'),false);
 assert.equal(validation.canEditRecipient('draft','sent'),false);
});
