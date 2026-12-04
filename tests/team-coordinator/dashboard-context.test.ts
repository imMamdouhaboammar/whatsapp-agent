import { expect, spyOn, test } from 'bun:test';
import { Hono } from 'hono';
import { isRecord } from '../../src/domain/sqlite-values';
import { registerDashboardAuth } from '../../src/server/dashboard-auth';
import { registerTeamCoordinatorContextRoutes } from '../../src/server/team-coordinator-context-routes';

const id = () => crypto.randomUUID();
const path = '/api/team-coordinator/v1/context';
const token = id();
const bearer = { authorization: `Bearer ${token}` };

function fixture(
  { credential = token, enabled = true, validMapping = true }: { credential?: string; enabled?: boolean; validMapping?: boolean } = {},
) {
  const app = new Hono();
  const dashboardOwner = { actorId: validMapping ? id() : 'invalid-owner', workspaceId: id() };
  const dashboard = registerDashboardAuth(app, credential);
  app.get('/api/coordinator-context-test/legacy', c => c.json({ verifiedOwner: dashboard(c) }));
  registerTeamCoordinatorContextRoutes(app, dashboard, enabled ? { dashboardOwner } : undefined);
  return { app, dashboardOwner };
}

async function login(app: Hono, credential = token): Promise<string> {
  const response = await app.request('/api/auth/session', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: credential })
  });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ authenticated: true });
  const cookie = response.headers.get('set-cookie')?.split(';')[0];
  if (!cookie) throw new Error('Expected issued dashboard session cookie');
  return cookie;
}

async function readContext(response: Response, workspaceId: string, cookie: string) {
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(response.headers.get('set-cookie')).toBeNull();
  const raw = await response.text();
  expect(raw).not.toContain(cookie.split('=')[1] ?? cookie);
  expect(raw).not.toContain(token);
  const value: unknown = JSON.parse(raw);
  if (!isRecord(value) || typeof value.sessionEpoch !== 'number' || !Number.isSafeInteger(value.sessionEpoch)) {
    throw new Error('Expected a safe numeric session epoch');
  }
  expect(value.sessionEpoch).toBeGreaterThanOrEqual(0);
  expect(value).toEqual({ workspaceId, sessionEpoch: value.sessionEpoch });
  return value.sessionEpoch;
}

test('only live browser-issued sessions produce the exact host workspace and a stable non-secret epoch', async () => {
  const f = fixture();
  const cookie = await login(f.app);
  const first = await readContext(await f.app.request(path, { headers: { cookie } }), f.dashboardOwner.workspaceId, cookie);
  const later = await readContext(await f.app.request(path, { headers: { cookie } }), f.dashboardOwner.workspaceId, cookie);
  expect(later).toBe(first);
  expect((await f.app.request(path + '?workspaceId=' + id(), { headers: { cookie } })).status).toBe(400);
  expect((await f.app.request(path, { method: 'POST', headers: { cookie } })).status).toBe(404);
});

test('disabled/malformed mapping and tokenless, bearer-only or invented cookies cannot return a browser context', async () => {
  for (const f of [fixture({ enabled: false }), fixture({ validMapping: false })]) {
    const cookie = await login(f.app);
    const unavailable = await f.app.request(path, { headers: { cookie } });
    expect(unavailable.status).toBe(503);
    expect(unavailable.headers.get('cache-control')).toBe('no-store');
  }
  const f = fixture();
  expect(await (await f.app.request('/api/coordinator-context-test/legacy', { headers: bearer })).json())
    .toEqual({ verifiedOwner: true });
  const unsecured = fixture({ credential: '' });
  expect(await (await unsecured.app.request('/api/auth/status')).json())
    .toEqual({ required: false, authenticated: true });
  const invalid = 'wa_owner_session=' + id();
  for (const response of [
    await f.app.request(path), await f.app.request(path, { headers: bearer }),
    await f.app.request(path, { headers: { ...bearer, cookie: invalid } }),
    await unsecured.app.request(path, { headers: { ...bearer, cookie: invalid } }),
  ]) {
    expect(response.status).toBe(401);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ error: 'Owner authentication required' });
  }
});

test('parallel sessions and separate app registrations have distinct epochs; sign-out only revokes its cookie', async () => {
  const f = fixture(), other = fixture();
  const [a, b, c] = await Promise.all([login(f.app), login(f.app), login(other.app)]);
  const epochA = await readContext(await f.app.request(path, { headers: { cookie: a } }), f.dashboardOwner.workspaceId, a);
  const epochB = await readContext(await f.app.request(path, { headers: { cookie: b } }), f.dashboardOwner.workspaceId, b);
  const epochC = await readContext(await other.app.request(path, { headers: { cookie: c } }), other.dashboardOwner.workspaceId, c);
  expect(new Set([epochA, epochB, epochC]).size).toBe(3);
  expect((await other.app.request(path, { headers: { ...bearer, cookie: a } })).status).toBe(401);
  expect((await f.app.request('/api/auth/session', { method: 'DELETE', headers: { cookie: a } })).status).toBe(200);
  expect((await f.app.request(path, { headers: { ...bearer, cookie: a } })).status).toBe(401);
  expect(await readContext(await f.app.request(path, { headers: { cookie: b } }), f.dashboardOwner.workspaceId, b)).toBe(epochB);
  const renewed = await login(f.app);
  expect(await readContext(await f.app.request(path, { headers: { cookie: renewed } }), f.dashboardOwner.workspaceId, renewed))
    .not.toBe(epochA);
});

test('expired sessions remain invalid even when combined with a valid service bearer', async () => {
  const f = fixture();
  const time = Date.now();
  const clock = spyOn(Date, 'now').mockReturnValue(time);
  try {
    const cookie = await login(f.app);
    clock.mockReturnValue(time + 12 * 60 * 60 * 1000);
    const invalid = await f.app.request(path, { headers: { ...bearer, cookie } });
    expect(invalid.status).toBe(401);
    expect(await invalid.json()).toEqual({ error: 'Owner authentication required' });
  } finally {
    clock.mockRestore();
  }
});
