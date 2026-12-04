import { expect, test } from 'bun:test';
import { isRecord } from '../../src/domain/sqlite-values';
import { createCoordinatorDraftPilotApp } from '../../scripts/coordinator-draft-pilot-server';

const base = 'http://127.0.0.1:5174';
const api = base + '/api/team-coordinator/v1';

test('local synthetic pilot requires a same-origin cookie and yields one replayable unconfirmed draft', async () => {
  const token = crypto.randomUUID();
  const { app, close } = createCoordinatorDraftPilotApp(token);
  try {
    expect((await app.request(api + '/context')).status).toBe(401);
    expect((await app.request(api + '/context', { headers: { host: 'not-local.example' } })).status).toBe(403);

    const login = await app.request(base + '/api/auth/session', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: base },
      body: JSON.stringify({ token }),
    });
    expect(login.status).toBe(200);
    const cookie = login.headers.get('set-cookie')?.split(';')[0] ?? '';
    expect(cookie).not.toBe('');
    const context = await app.request(api + '/context', { headers: { cookie } });
    expect(context.status).toBe(200);
    const projects = await app.request(api + '/projects', { headers: { cookie } });
    expect(projects.status).toBe(200);
    const page: unknown = await projects.json();
    if (!isRecord(page) || !Array.isArray(page.projects)) throw new Error('Expected catalog page');
    const project: unknown = page.projects[0];
    if (!isRecord(project) || typeof project.id !== 'string') throw new Error('Expected project ID');
    expect(page.projects).toHaveLength(1);
    expect(page.nextCursor).toBeNull();
    const body = JSON.stringify({
      requestId: crypto.randomUUID(), projectId: project.id,
      brief: 'Private synthetic input marker', deadlineNotRequired: true,
    });
    const submit = (origin: string) => app.request(api + '/objectives/propose', {
      method: 'POST', headers: { cookie, origin, 'content-type': 'application/json' }, body,
    });
    expect((await submit('http://localhost:5174')).status).toBe(403);
    const proposal = await submit(base);
    expect(proposal.status).toBe(200);
    const result = await proposal.text();
    expect(result).toContain('"narrativeAuthority":"unconfirmed_model_proposal"');
    expect(result).not.toMatch(/Private synthetic input marker|local-synthetic-fixture|"fence"/);
    expect(await (await submit(base)).text()).toBe(result);
  } finally {
    close();
  }
});

test('local synthetic pilot cannot be created with a blank token', () => {
  expect(() => createCoordinatorDraftPilotApp('  ')).toThrow('nonblank pilot token');
});
