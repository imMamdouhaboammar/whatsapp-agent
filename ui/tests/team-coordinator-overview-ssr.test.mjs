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
const { createTeamCoordinatorReadClient } = await vite.ssrLoadModule('/src/api/team-coordinator.ts');
const { CoordinatorOverview, CoordinatorOverviewContent } =
  await vite.ssrLoadModule('/src/components/team-coordinator/CoordinatorOverview.tsx');
const { requestCoordinatorOverview, resolveCoordinatorOverview } =
  await vite.ssrLoadModule('/src/components/team-coordinator/coordinator-overview-state.ts');

const projectId = '20000000-0000-4000-8000-000000000001';
const otherProjectId = '20000000-0000-4000-8000-000000000002';
const workspaceId = '20000000-0000-4000-8000-000000000003';
const objectiveId = '20000000-0000-4000-8000-000000000004';
const cutoffAt = Date.UTC(2026, 11, 4, 12, 30);
const observedAt = cutoffAt - 60_000;
const report = (id, substantiation, evidence = []) => ({
  taskId: `20000000-0000-4000-8000-00000000000${id}`, objectiveId, state: 'completed', health: 'unknown',
  dueAt: null, overdue: false, blocker: null, substantiation, evidence,
  source: { taskEventAt: cutoffAt, observedAt: evidence.length ? observedAt : null, ageMs: evidence.length ? 60_000 : null },
  dependencies: null, decisions: null,
});
const ready = {
  workspaceId, projectId, cutoffAt, sources: { dependencies: 'unavailable', approvals: 'unavailable' },
  tasks: [report(5, 'reviewed_complete', [{ evidenceId: objectiveId, kind: 'reviewer_decision', observedAt }]),
    report(6, 'self_attested_complete'), report(7, 'unknown')],
  nextCursor: { objectiveId, taskId: '20000000-0000-4000-8000-000000000007' },
  counts: { basis: 'page', onPage: 3, reviewedComplete: 1, selfAttestedComplete: 1,
    participantClaims: 0, unknown: 1, overdueOpen: 0 },
};

function render(Component, props, language = 'en') {
  return renderToStaticMarkup(createElement(LocaleProvider, { initial: language }, createElement(Component, props)));
}

await test('scoped overview starts in loading in both supported languages without action controls', () => {
  const en = render(CoordinatorOverview, { projectId });
  const ar = render(CoordinatorOverview, { projectId }, 'ar');
  assert.match(en, /lang="en" dir="ltr"/);
  assert.match(ar, /lang="ar" dir="rtl"/);
  assert.match(en, /Loading project snapshot/);
  assert.match(ar, /جارٍ تحميل بيانات المشروع/);
  assert.match(en, /aria-busy="true"/);
  assert.doesNotMatch(en, /<button[^>]*>(Approve|Send|Create)/i);
});

await test('read-only snapshot separates reviewed, self-reported and unknown evidence and labels cutoff UTC', () => {
  const markup = render(CoordinatorOverviewContent, { state: { phase: 'ready', snapshot: ready }, onRefresh() {} });
  assert.match(markup, /Verified completion/);
  assert.match(markup, /Self-reported completion/);
  assert.match(markup, /Completion not verified/);
  assert.match(markup, /Evidence unavailable/);
  assert.match(markup, /Snapshot cutoff/);
  assert.match(markup, /2026-12-04T12:30:00\.000Z/);
  assert.match(markup, /2026-12-04T12:29:00\.000Z/);
  assert.match(markup, /UTC/);
  assert.match(markup, /first page/i);
  assert.match(markup, /More tasks exist/);
  assert.match(markup, /<details>/);
  assert.equal([...markup.matchAll(/<span>Completed<\/span>/g)].length, 1);
  assert.equal([...markup.matchAll(/<span>Completion not verified<\/span>/g)].length, 2);
});

const view = state => render(CoordinatorOverviewContent, { state, onRefresh() {} });

await test('empty, retryable unavailable, access denial, and retained stale snapshots differ', () => {
  assert.match(view({ phase: 'ready', snapshot: { ...ready, tasks: [], nextCursor: null } }), /No tasks in this project/);
  assert.match(view({ phase: 'unavailable' }), /unavailable/);
  assert.match(view({ phase: 'denied' }), /Owner access required/);
  assert.match(view({ phase: 'missing' }), /Project not found or no longer accessible/);
  assert.match(view({ phase: 'refreshing', snapshot: ready }), /Refreshing/);
  const stale = view({ phase: 'stale', snapshot: ready });
  assert.match(stale, /Showing the last available snapshot/);
  assert.match(stale, /Snapshot cutoff/);
  assert.doesNotMatch(view({ phase: 'denied' }), /Snapshot cutoff/);
});

await test('calls the real typed digest client with only project scope and ignores late completion on abort', async () => {
  const controller = new AbortController();
  let release;
  const api = createTeamCoordinatorReadClient((url, request) => {
    assert.equal(url, `/api/team-coordinator/v1/digest?projectId=${projectId}`);
    assert.equal(request.signal, controller.signal);
    return new Promise(resolve => { release = resolve; });
  });
  const original = requestCoordinatorOverview(projectId, controller.signal, api);
  controller.abort();
  release(Response.json(ready));
  const next = createTeamCoordinatorReadClient(async url => {
    assert.equal(url, `/api/team-coordinator/v1/digest?projectId=${otherProjectId}`);
    return Response.json({ ...ready, projectId: otherProjectId });
  });
  const current = await requestCoordinatorOverview(otherProjectId, new AbortController().signal, next);
  assert.equal(current.snapshot.projectId, otherProjectId);
  assert.equal(await original, undefined);
});

await test('uses statuses from the real typed client without rendering arbitrary backend errors', async () => {
  for (const [status, phase] of [[401, 'denied'], [403, 'denied'], [404, 'missing'], [503, 'unavailable']]) {
    const api = createTeamCoordinatorReadClient(async () => Response.json({ error: 'private upstream text' }, { status }));
    assert.deepEqual(await requestCoordinatorOverview(projectId, new AbortController().signal, api), { phase });
  }
});

await test('refresh transition preserves only older same-project snapshot on temporary failure and drops it on access loss', () => {
  const previous = { phase: 'refreshing', snapshot: ready };
  assert.deepEqual(resolveCoordinatorOverview(previous, { phase: 'unavailable' }), { phase: 'stale', snapshot: ready });
  const older = { phase: 'ready', snapshot: { ...ready, cutoffAt: ready.cutoffAt - 1 } };
  assert.deepEqual(resolveCoordinatorOverview(previous, older), { phase: 'stale', snapshot: ready });
  const newer = { phase: 'ready', snapshot: { ...ready, cutoffAt: ready.cutoffAt + 1 } };
  assert.deepEqual(resolveCoordinatorOverview(previous, newer), newer);
  for (const phase of ['denied', 'missing']) {
    const next = resolveCoordinatorOverview(previous, { phase });
    assert.deepEqual(next, { phase });
    assert.doesNotMatch(view(next), /Snapshot cutoff/);
  }
});
