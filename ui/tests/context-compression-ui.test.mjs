import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {createServer} from 'vite';
const vite=await createServer({root:fileURLToPath(new URL('..',import.meta.url)),configFile:false,server:{middlewareMode:true},appType:'custom'});
after(()=>vite.close());
const {LocaleProvider}=await vite.ssrLoadModule('/src/i18n.tsx');
const {ContextCompressionModal}=await vite.ssrLoadModule('/src/components/ContextCompressionModal.tsx');
const {responseContracts}=await vite.ssrLoadModule('/src/api/response-contracts.ts');
const status={chatId:'fixture',model:'default',modelLimitTokens:100000,targetContextBudget:32000,currentTokens:500,tokensSaved:0,compressionRatio:0,activeFoldsCount:0,tier1Count:0,tier2Count:0,tier3Count:0,rawMessageCount:20,uncompressedMessageCount:10,preservedRecentCount:10,nudgeDecision:'idle'};
void test('context modal has accessible overview and memory search tabs with estimated metrics',()=>{
 const html=renderToStaticMarkup(createElement(LocaleProvider,{initial:'en'},createElement(ContextCompressionModal,{chatId:'fixture',status,onRefresh:async()=>{},onStatusChange:()=>{},onClose:()=>{}})));
 assert.match(html,/role="tablist"/);
 assert.match(html,/role="tabpanel"/);
 assert.match(html,/Estimated context usage/);
 assert.match(html,/Original messages are preserved/);
});
void test('compression API distinguishes accepted jobs from terminal outcomes',()=>{
 assert.equal(responseContracts.foldCompression({chatId:'fixture',status:'scheduled'}),false);
 assert.equal(responseContracts.foldCompression({chatId:'fixture',status:'scheduled',jobId:'job'}),true);
 assert.equal(responseContracts.foldJob({chatId:'fixture',jobId:'job',status:'processing',fold:null,context:null}),true);
 assert.equal(responseContracts.foldJob({chatId:'fixture',jobId:'job',status:'completed',fold:null,context:null}),false);
 assert.equal(responseContracts.foldJob({chatId:'fixture',jobId:'job',status:'no_eligible',fold:null,context:status}),true);
});
