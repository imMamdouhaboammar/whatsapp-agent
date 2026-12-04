import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

const root = fileURLToPath(new URL('..', import.meta.url));
const vite = await createServer({ root, configFile: false, server: { middlewareMode: true, hmr: false }, appType: 'custom' });
after(async () => { await vite.close(); });
const { LocaleProvider } = await vite.ssrLoadModule('/src/i18n.tsx');
const { createTeamCoordinatorReadClient } = await vite.ssrLoadModule('/src/api/team-coordinator.ts');
const { CoordinatorBrowserContext } = await vite.ssrLoadModule('/src/components/team-coordinator/CoordinatorBrowserContext.tsx');

const workspaceId = '20000000-0000-4000-8000-000000000001';
const scope = { workspaceId, sessionEpoch: 123 };

function view(ownerSessionRevision, language = 'en') {
  return renderToStaticMarkup(createElement(LocaleProvider, { initial: language },
    createElement(CoordinatorBrowserContext, { ownerSessionRevision })));
}

await test('only requests the same-origin browser context without scope, body or credential material', async () => {
  const signal = new AbortController().signal;
  const api = createTeamCoordinatorReadClient(async (path, init) => {
    assert.equal(path, '/api/team-coordinator/v1/context');
    assert.deepEqual(init, { method: 'GET', cache: 'no-store', credentials: 'same-origin', redirect: 'error', signal });
    return Response.json(scope);
  });
  assert.deepEqual(await api.getContext({ signal }), scope);
});

await test('rejects malformed or credential-bearing responses and preserves safe error status', async () => {
  for (const data of [{ ...scope, sessionEpoch: '123' }, { ...scope, sessionEpoch: -1 },
    { ...scope, sessionEpoch: Number.MAX_SAFE_INTEGER + 1 }, { ...scope, workspaceId: 'other' },
    { ...scope, authToken: 'synthetic forbidden field' }]) {
    const api = createTeamCoordinatorReadClient(async () => Response.json(data));
    await assert.rejects(api.getContext(), { name: 'ApiError', status: 200 });
  }
  for (const status of [401, 403, 503]) {
    const api = createTeamCoordinatorReadClient(async () => Response.json({ error: 'upstream private text' }, { status }));
    await assert.rejects(api.getContext(), { name: 'ApiError', status, message: 'Team coordinator read failed' });
  }
});

await test('a pre-aborted or cancelled read never returns usable scope', async () => {
  const controller = new AbortController();
  let hits = 0;
  let release;
  const api = createTeamCoordinatorReadClient(async () => {
    hits++;
    return await new Promise(resolve => { release = resolve; });
  });
  const inflight = api.getContext({ signal: controller.signal });
  controller.abort();
  release(Response.json(scope));
  await assert.rejects(inflight, { name: 'AbortError' });
  await assert.rejects(api.getContext({ signal: controller.signal }), { name: 'AbortError' });
  assert.equal(hits, 1);
});

await test('SSR fails closed without a valid host lifecycle and never preloads the scoped catalog', () => {
  for (const invalid of [null, undefined, -1, Infinity, '123']) {
    const markup = view(invalid);
    assert.match(markup, /Verified owner access required/);
    assert.doesNotMatch(markup, /Loading projects|Snapshot cutoff|<select/);
  }
  const en = view(1);
  const ar = view(1, 'ar');
  assert.match(en, /lang="en" dir="ltr"/);
  assert.match(ar, /lang="ar" dir="rtl"/);
  assert.match(en, /Checking owner access/);
  assert.match(ar, /جارٍ التحقق من دخول المالك/);
  assert.doesNotMatch(en, /Loading projects|Snapshot cutoff|<select/);
  assert.doesNotMatch(en, new RegExp(workspaceId));
});
