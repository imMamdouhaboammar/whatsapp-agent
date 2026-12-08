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
const { createTeamCoordinatorReadClient, createTeamCoordinatorHostClient } = await vite.ssrLoadModule('/src/api/team-coordinator.ts');
const { CoordinatorProjectPicker, CoordinatorProjectPickerContent } =
  await vite.ssrLoadModule('/src/components/team-coordinator/CoordinatorProjectPicker.tsx');

const id = n => '20000000-0000-4000-8000-00000000000' + n;
const page = { projects: [{ id: id(2) }, { id: id(3) }], nextCursor: id(3) };
const noOp = () => {};
function render(Component, props, language = 'en') {
  return renderToStaticMarkup(createElement(LocaleProvider, { initial: language }, createElement(Component, props)));
}
function content(state, selectedProjectId, language) {
  return render(CoordinatorProjectPickerContent,
    { state, selectedProjectId, onSelectionChange: noOp, onPage: noOp, onRefresh: noOp }, language);
}

await test('requests the real first and next catalog page without project scope or private data', async () => {
  const requests = [];
  const signal = new AbortController().signal;
  const api = createTeamCoordinatorReadClient(async (url, init) => {
    requests.push(url);
    assert.equal(init.signal, signal);
    assert.equal(init.method, 'GET');
    assert.equal(init.credentials, 'same-origin');
    assert.equal(init.cache, 'no-store');
    assert.equal(init.body, undefined);
    return Response.json(page);
  });
  assert.deepEqual(await api.listProjects({ signal }), page);
  assert.deepEqual(await api.listProjects({ signal, after: id(1), limit: 2 }), page);
  assert.deepEqual(requests, ['/api/team-coordinator/v1/projects',
    '/api/team-coordinator/v1/projects?limit=2&afterProjectId=' + id(1)]);
});

await test('rejects duplicate rows, unexpected titles and a non-list cursor; preserves abort', async () => {
  for (const payload of [{ projects: [{ id: id(2), title: 'not a wire field' }], nextCursor: null },
    { projects: [{ id: id(2) }, { id: id(2) }], nextCursor: null },
    { projects: [{ id: id(2) }], nextCursor: id(3) }]) {
    const api = createTeamCoordinatorReadClient(async () => Response.json(payload));
    await assert.rejects(api.listProjects(), { name: 'ApiError', status: 200 });
  }
  let reads = 0;
  const api = createTeamCoordinatorReadClient(async () => { reads++; return Response.json(page); });
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(api.listProjects({ signal: controller.signal }), { name: 'AbortError' });
  assert.equal(reads, 0);
});

await test('selection is explicit, current-page only, and remains empty if the selected ID disappeared', () => {
  const state = { phase: 'ready', page, after: undefined };
  const selected = content(state, id(2));
  assert.match(selected, new RegExp(`value="${id(2)}" selected=""`));
  assert.match(selected, /Next page/);
  const revoked = content(state, id(1));
  assert.doesNotMatch(revoked, new RegExp(id(1)));
  assert.match(revoked, /value="" selected=""/);
  assert.match(content({ ...state, after: id(1) }, null, 'ar'), /lang="ar" dir="rtl"/);
  assert.match(content({ ...state, after: id(1) }, null), /First page/);
});

await test('loading, empty, unavailable, missing, and denied do not invent project options', () => {
  const en = render(CoordinatorProjectPicker, { selectedProjectId: id(1), onSelectionChange: noOp });
  assert.match(en, /lang="en" dir="ltr"/);
  assert.match(en, /Loading projects/);
  assert.doesNotMatch(en, new RegExp(id(1)));
  for (const [phase, label] of [['denied', /Owner access required/], ['missing', /page is no longer available/],
    ['unavailable', /Project catalog unavailable/]]) {
    const markup = content({ phase, after: id(1) }, id(2));
    assert.match(markup, label);
    assert.doesNotMatch(markup, /<option/);
  }
  assert.match(content({ phase: 'ready', page: { projects: [], nextCursor: null } }, null), /No accessible projects/);
});

await test('project approvals and member metadata have bounded scoped read contracts', async () => {
  const approval = {id:id(4),taskId:id(3),recipientMemberId:id(2),revision:0,digest:'a'.repeat(64),text:'Exact draft',expiresAt:1800000000000};
  const requests=[];
  const api=createTeamCoordinatorReadClient(async (url,init)=>{
    requests.push([url,init.method]);
    return Response.json(url.includes('/approvals')?{items:[approval],nextCursor:null}:{members:[{memberId:id(2),revision:1,revoked:false}],nextCursor:null});
  });
  assert.deepEqual(await api.listApprovals(id(1)),{items:[approval],nextCursor:null});
  assert.deepEqual(await api.listMembers(id(1)),{members:[{memberId:id(2),revision:1,revoked:false}],nextCursor:null});
  assert.deepEqual(requests,[['/api/team-coordinator/v1/approvals?projectId='+id(1),'GET'],['/api/team-coordinator/v1/members?projectId='+id(1),'GET']]);
  const malformed=createTeamCoordinatorReadClient(async()=>Response.json({items:[{...approval,digest:'wrong'}],nextCursor:null}));
  await assert.rejects(malformed.listApprovals(id(1)),{name:'ApiError'});
});

await test('production catalog preserves confirmed project names without accepting arbitrary fields', async () => {
  const named = { projects: [{ id: id(2), name: 'Launch plan' }], nextCursor: null };
  const api = createTeamCoordinatorReadClient(async () => Response.json(named));
  assert.deepEqual(await api.listProjects(), named);
  assert.match(content({ phase: 'ready', page: named }, id(2)), /Launch plan/);
  for (const project of [{ id: id(2), name: '' }, { id: id(2), name: 'Launch', actorId: id(1) }]) {
    const invalid = createTeamCoordinatorReadClient(async () => Response.json({ projects: [project], nextCursor: null }));
    await assert.rejects(invalid.listProjects(), { name: 'ApiError' });
  }
});

await test('production setup and creation require strict confirmed response contracts and preserve the caller request ID', async () => {
  const requests = [];
  const project = { id: id(2), name: 'Launch plan' };
  const api = createTeamCoordinatorHostClient(async (url, init) => {
    requests.push({ url, init });
    return Response.json(url.endsWith('/projects') ? project : { state: url.endsWith('/setup') ? 'restart_required' : 'setup_required' });
  });
  assert.deepEqual(await api.status(), { state: 'setup_required' });
  assert.deepEqual(await api.setup(), { state: 'restart_required' });
  assert.deepEqual(await api.createProject({ name: project.name, requestId: id(1) }), project);
  assert.deepEqual(JSON.parse(requests[1].init.body), { confirm: true });
  assert.deepEqual(JSON.parse(requests[2].init.body), { name: project.name, requestId: id(1) });
  assert.ok(requests.every(r => r.init.credentials === 'same-origin'));
  const invalid = createTeamCoordinatorHostClient(async () => Response.json({ ...project, name: 'Different' }));
  await assert.rejects(invalid.createProject({ name: project.name, requestId: id(1) }), { name: 'ApiError' });
});

await test('host status distinguishes a recognized storage failure from an unrecognized unavailable response',async()=>{
  for(const [state,error] of [['storage_integrity_failure','TEAM_HOST_STORAGE_INTEGRITY_FAILURE'],['configuration_unavailable','TEAM_HOST_UNAVAILABLE']]){
    const client=createTeamCoordinatorHostClient(async()=>Response.json({state,error},{status:503}));
    assert.deepEqual(await client.status(),{state});
  }
  const invalid=createTeamCoordinatorHostClient(async()=>Response.json({state:'ready',error:'unexpected'},{status:503}));
  await assert.rejects(invalid.status(),{name:'ApiError',status:503});
});
