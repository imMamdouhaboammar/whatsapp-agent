import { Database } from 'bun:sqlite';
import { afterEach, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TeamDraftRequestConflict, TeamDraftRequestReceipts, TeamDraftRequestUnavailable }
  from '../../src/agent/team-coordinator/draft-request-receipts';
import { TeamCoordinatorRepository } from '../../src/agent/team-coordinator/repository';

const id = () => crypto.randomUUID();
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const dispose: (() => void)[] = [];
afterEach(() => { for (const close of dispose.splice(0).toReversed()) close(); });

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'tc-draft-receipts-'));
  dispose.push(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, 'fixture.db');
  const handles = new Set<Database>();
  dispose.push(() => { for (const handle of handles) handle.close(); });
  function open() {
    const db = new Database(path);
    db.exec('PRAGMA foreign_keys = ON');
    handles.add(db);
    return db;
  }
  function stop(handle: Database) {
    handle.close();
    handles.delete(handle);
  }
  const db = open();
  const scope = { workspaceId: id(), actorId: id() };
  const foreignScope = { workspaceId: id(), actorId: id() };
  const projectId = id(), otherProjectId = id();
  const repository = new TeamCoordinatorRepository(db);
  for (const project of [projectId, otherProjectId]) repository.createProject(scope.workspaceId, project);
  repository.createProject(foreignScope.workspaceId, projectId);
  const approvedProjects = new Set<string>([projectId, otherProjectId]);
  let allowed = true, checks = 0;
  function ledger(handle: Database, host = scope) {
    return new TeamDraftRequestReceipts(handle, host, (candidate, txn) => {
      expect(txn).toBe(handle);
      expect(txn.inTransaction).toBe(true);
      expect(candidate.actorId).toBe(host.actorId);
      expect(candidate.workspaceId).toBe(host.workspaceId);
      checks++;
      return allowed && approvedProjects.has(candidate.projectId);
    });
  }
  const request = { projectId, requestId: id(), requestDigest: hash('synthetic-private-brief') };
  return {
    db, open, stop, ledger, scope, projectId, otherProjectId, foreignScope, request,
    setAllowed: (value: boolean) => { allowed = value; }, checks: () => checks
  };
}

test('one connection earns the fence, replay stays pending after restart and cannot reacquire', () => {
  const f = fixture();
  const first = f.ledger(f.db);
  const contender = f.ledger(f.open());
  const won = first.reserve(f.request);
  expect(won).toMatchObject({ took: true, status: 'pending', receiptHash: null });
  if (!won.took) throw new Error('Expected first reservation');
  expect(won.fence).toMatch(/^[a-f0-9]{64}$/);
  expect(contender.reserve(f.request)).toEqual({ took: false, status: 'pending', receiptHash: null });
  f.stop(f.db);
  const restarted = f.ledger(f.open());
  expect(restarted.reserve(f.request)).toEqual({ took: false, status: 'pending', receiptHash: null });
  expect(() => restarted.finish(f.request, hash('not-the-fence'), { status: 'completed', receiptHash: hash('safe-preview') }))
    .toThrow(TeamDraftRequestConflict);
  expect(restarted.reserve(f.request)).toEqual({ took: false, status: 'pending', receiptHash: null });
});

test('only exact fence may finish; an immutable terminal receipt and hash survive restart', () => {
  const f = fixture(), first = f.ledger(f.db);
  const won = first.reserve(f.request);
  if (!won.took) throw new Error('Expected first reservation');
  const receipt = { status: 'completed' as const, receiptHash: hash('synthetic-private-result') };
  expect(first.finish(f.request, won.fence, receipt)).toEqual(receipt);
  expect(first.finish(f.request, won.fence, receipt)).toEqual(receipt);
  expect(() => first.finish(f.request, won.fence, { status: 'failed', receiptHash: null })).toThrow(TeamDraftRequestConflict);
  expect(() => first.finish(f.request, hash('not-the-fence'), receipt)).toThrow(TeamDraftRequestConflict);
  const bytes = JSON.stringify(f.db.query('SELECT * FROM tc_draft_request_receipts').all());
  expect(bytes).toContain(f.request.requestDigest);
  expect(bytes).toContain(receipt.receiptHash);
  expect(bytes).not.toContain(won.fence);
  expect(bytes).not.toContain('synthetic-private-brief');
  expect(bytes).not.toContain('synthetic-private-result');
  f.stop(f.db);
  expect(f.ledger(f.open()).reserve(f.request)).toEqual({ took: false, ...receipt });
});

test('separate authorized scopes reuse an ID without exposing one another; same scope validates its digest', () => {
  const f = fixture(), local = f.ledger(f.db);
  const won = local.reserve(f.request);
  if (!won.took) throw new Error('Expected first reservation');
  const foreign = f.ledger(f.open(), f.foreignScope);
  const differentOwner = f.ledger(f.open(), { ...f.scope, actorId: id() });
  const otherProject = { ...f.request, projectId: f.otherProjectId, requestDigest: hash('another-project-brief') };
  const foreignRequest = { ...f.request, requestDigest: hash('another-workspace-brief') };
  const differentOwnerRequest = { ...f.request, requestDigest: hash('another-owner-brief') };
  expect(local.reserve(otherProject)).toMatchObject({ took: true, status: 'pending' });
  expect(foreign.reserve(foreignRequest)).toMatchObject({ took: true, status: 'pending' });
  expect(differentOwner.reserve(differentOwnerRequest)).toMatchObject({ took: true, status: 'pending' });
  expect(() => foreign.finish(foreignRequest, won.fence, { status: 'failed', receiptHash: null })).toThrow(TeamDraftRequestConflict);
  expect(() => local.reserve({ ...f.request, requestDigest: hash('different') })).toThrow(TeamDraftRequestConflict);
  f.setAllowed(false);
  expect(() => local.reserve(f.request)).toThrow(TeamDraftRequestUnavailable);
  expect(() => local.reserve({ ...f.request, requestDigest: hash('different') })).toThrow(TeamDraftRequestUnavailable);
  expect(() => local.finish(f.request, won.fence, { status: 'uncertain', receiptHash: null })).toThrow(TeamDraftRequestUnavailable);
  f.setAllowed(true);
  expect(local.reserve(f.request)).toEqual({ took: false, status: 'pending', receiptHash: null });
  expect(local.finish(f.request, won.fence, { status: 'uncertain', receiptHash: null })).toEqual({ status: 'uncertain', receiptHash: null });
  expect(f.ledger(f.open()).reserve(f.request)).toEqual({ took: false, status: 'uncertain', receiptHash: null });
  expect(foreign.reserve(foreignRequest)).toEqual({ took: false, status: 'pending', receiptHash: null });
  expect(differentOwner.reserve(differentOwnerRequest)).toEqual({ took: false, status: 'pending', receiptHash: null });
  expect(local.reserve(otherProject)).toEqual({ took: false, status: 'pending', receiptHash: null });
});

test('bad identifiers, digest, fence, or terminal hash fail before authorization or persistence', () => {
  const f = fixture(), receipts = f.ledger(f.db);
  expect(() => receipts.reserve({ ...f.request, requestId: 'not-uuid' })).toThrow(TypeError);
  expect(() => receipts.reserve({ ...f.request, requestDigest: 'synthetic-private-brief' })).toThrow(TypeError);
  expect(() => receipts.finish(f.request, 'not-a-fence', { status: 'failed', receiptHash: null })).toThrow(TypeError);
  expect(() => receipts.finish(f.request, hash('fence'), { status: 'completed', receiptHash: 'plaintext' })).toThrow(TypeError);
  expect(f.checks()).toBe(0);
  expect(f.db.query('SELECT * FROM tc_draft_request_receipts').all()).toEqual([]);
  const won = receipts.reserve(f.request);
  if (!won.took) throw new Error('Expected first reservation');
  expect(receipts.finish(f.request, won.fence, { status: 'failed', receiptHash: null })).toEqual({ status: 'failed', receiptHash: null });
  expect(receipts.reserve(f.request)).toEqual({ took: false, status: 'failed', receiptHash: null });
});

test('rejects reserve and finish inside an outer transaction before invoking any grant', () => {
  const f = fixture();
  const receipts = f.ledger(f.db);
  const won = receipts.reserve(f.request);
  if (!won.took) throw new Error('Expected first reservation');
  const checksBefore = f.checks();
  const newRequest = { ...f.request, requestId: id() };
  f.db.transaction(() => {
    expect(() => receipts.reserve(newRequest)).toThrow(TeamDraftRequestUnavailable);
    expect(() => receipts.reserve(f.request)).toThrow(TeamDraftRequestUnavailable);
    expect(() => receipts.finish(f.request, won.fence, { status: 'failed', receiptHash: null })).toThrow(TeamDraftRequestUnavailable);
    expect(f.checks()).toBe(checksBefore);
    expect(f.db.query('SELECT request_id, status FROM tc_draft_request_receipts').all())
      .toEqual([{ request_id: f.request.requestId, status: 'pending' }]);
  }).immediate();
  expect(receipts.reserve(newRequest)).toMatchObject({ took: true, status: 'pending' });
  expect(receipts.finish(f.request, won.fence, { status: 'failed', receiptHash: null })).toEqual({ status: 'failed', receiptHash: null });
});

test('overlapping SQLite writes cannot award a second fence or leave a partial reservation', () => {
  const f = fixture();
  const first = f.ledger(f.db);
  const connection = f.open();
  const contender = f.ledger(connection);
  f.db.transaction(() => {
    expect(() => contender.reserve(f.request)).toThrow(expect.objectContaining({ code: 'SQLITE_BUSY' }));
    expect(connection.query('SELECT count(*) AS count FROM tc_draft_request_receipts').get()).toEqual({ count: 0 });
  }).immediate();
  expect(first.reserve(f.request).took).toBe(true);
  expect(contender.reserve(f.request)).toEqual({ took: false, status: 'pending', receiptHash: null });
  expect(connection.query('SELECT count(*) AS count FROM tc_draft_request_receipts').get()).toEqual({ count: 1 });
});
