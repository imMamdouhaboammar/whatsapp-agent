import { Database } from 'bun:sqlite';
import { afterEach, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TeamDraftRequestConflict, TeamDraftRequestReceipts, TeamDraftRequestUnavailable } from '../../src/agent/team-coordinator/draft-request-receipts';
import { TeamCoordinatorRepository } from '../../src/agent/team-coordinator/repository';

const id = () => crypto.randomUUID();
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const cleanup: (() => void)[] = [];
afterEach(() => { for (const close of cleanup.splice(0).toReversed()) close(); });

function fixture() {
  const folder = mkdtempSync(join(tmpdir(), 'tc-artifact-'));
  cleanup.push(() => rmSync(folder, { recursive: true, force: true }));
  const owner = { workspaceId: id(), actorId: id() };
  const foreign = { workspaceId: id(), actorId: id() };
  const projectId = id();
  const member = id();
  const request = { projectId, requestId: id(), requestDigest: hash('synthetic request') };
  const context = {
    principal: { role: 'owner', id: owner.actorId, workspaceId: owner.workspaceId },
    project: { workspaceId: owner.workspaceId, id: projectId, zone: 'UTC' },
    allowedPersonIds: [member], desiredDueAt: null, deadlineNotRequired: true
  };
  const candidate = {
    state: 'draft', activation: 'approval_required', narrativeAuthority: 'unconfirmed_model_proposal',
    workspaceId: owner.workspaceId, projectId, proposedBy: owner.actorId, zone: 'UTC', desiredDueAt: null,
    objective: 'Synthetic objective', questions: ['Raw side question'], dependencies: [],
    tasks: [{ key: 'quote', title: 'Review quote', assigneeId: member, suggestedCriteria: [],
      dueAt: null, deadlineSource: 'owner_no_deadline', unresolved: ['criteria'] }],
    provenance: { modelId: 'synthetic model detail', skillVersion: 1, templateHash: hash('template'),
      outputHash: hash('original response'), attempts: 1, elapsedMs: 0 },
  };
  let allowed = true;
  function connection() {
    const db = new Database(join(folder, 'data.db'));
    db.exec('PRAGMA foreign_keys = ON');
    cleanup.push(() => db.close());
    return db;
  }
  const db = connection();
  const repository = new TeamCoordinatorRepository(db);
  repository.createProject(owner.workspaceId, projectId);
  repository.createProject(foreign.workspaceId, projectId);
  function ledger(handle: Database, scope = owner) {
    return new TeamDraftRequestReceipts(handle, scope, (received, transaction) => {
      expect(transaction).toBe(handle);
      expect(transaction.inTransaction).toBe(true);
      return allowed && received.workspaceId === scope.workspaceId && received.actorId === scope.actorId
        && received.projectId === projectId;
    });
  }
  const store = ledger(db);
  const won = store.reserve(request);
  if (!won.took) throw new Error('Expected fixture reservation');
  return { connection, db, ledger, candidate, context, request, store, foreign, won, deny: () => { allowed = false; } };
}

test('only exact unconfirmed review persists and replays with current grant and facts across connections', () => {
  const f = fixture();
  expect(f.store.readDraftReview(f.request, f.context)).toBeUndefined();
  const result = f.store.completeWithDraftReview(f.request, f.won.fence, f.context, f.candidate);
  expect(result.review.state).toBe('draft');
  expect(result.review.narrativeAuthority).toBe('unconfirmed_model_proposal');
  expect(result.artifactDigest).toBe(hash(JSON.stringify(result.review)));
  expect(result.artifactDigest).not.toBe(f.candidate.provenance.outputHash);
  expect(JSON.stringify(result)).not.toMatch(/Raw side question|synthetic model detail|"fence"/);
  const reopen = f.ledger(f.connection());
  expect(reopen.reserve(f.request)).toEqual({ took: false, status: 'completed', receiptHash: result.artifactDigest });
  expect(reopen.readDraftReview(f.request, f.context)).toEqual(result);
  expect(reopen.completeWithDraftReview(f.request, f.won.fence, f.context, f.candidate)).toEqual(result);
  expect(() => reopen.completeWithDraftReview(f.request, f.won.fence, f.context,
    { ...f.candidate, objective: 'Different review' })).toThrow(TeamDraftRequestConflict);
  expect(reopen.readDraftReview(f.request, { ...f.context, allowedPersonIds: [] })).toBeUndefined();
  const foreign = f.ledger(f.connection(), f.foreign);
  const foreignFacts = { ...f.context, principal: { ...f.context.principal, id: f.foreign.actorId, workspaceId: f.foreign.workspaceId },
    project: { ...f.context.project, workspaceId: f.foreign.workspaceId } };
  expect(foreign.reserve(f.request).took).toBe(true);
  expect(foreign.readDraftReview(f.request, foreignFacts)).toBeUndefined();
  f.deny();
  expect(() => reopen.readDraftReview(f.request, f.context)).toThrow(TeamDraftRequestUnavailable);
});

test('failed companion insert cannot leave a completed receipt; corrupted bytes fail closed', () => {
  const f = fixture();
  const second = f.ledger(f.connection());
  f.db.exec(`CREATE TEMP TRIGGER fail_artifact BEFORE INSERT ON tc_draft_review_artifacts
    BEGIN SELECT RAISE(ABORT, 'synthetic artifact failure'); END`);
  expect(() => f.store.completeWithDraftReview(f.request, f.won.fence, f.context, f.candidate)).toThrow('synthetic artifact failure');
  expect(second.reserve(f.request)).toEqual({ took: false, status: 'pending', receiptHash: null });
  expect(second.readDraftReview(f.request, f.context)).toBeUndefined();
  f.db.exec('DROP TRIGGER fail_artifact');
  f.store.completeWithDraftReview(f.request, f.won.fence, f.context, f.candidate);
  f.db.exec(`UPDATE tc_draft_review_artifacts SET review_json='{}'`);
  expect(() => second.readDraftReview(f.request, f.context)).toThrow(TeamDraftRequestUnavailable);
});

test('opaque legacy completion is not a review and nested operations cannot expose uncommitted results', () => {
  const f = fixture();
  f.db.exec('BEGIN IMMEDIATE');
  expect(() => f.store.completeWithDraftReview(f.request, f.won.fence, f.context, f.candidate))
    .toThrow(TeamDraftRequestUnavailable);
  expect(() => f.store.readDraftReview(f.request, f.context)).toThrow(TeamDraftRequestUnavailable);
  f.db.exec('ROLLBACK');
  const legacy = { status: 'completed' as const, receiptHash: hash('legacy receipt') };
  expect(f.store.finish(f.request, f.won.fence, legacy)).toEqual(legacy);
  const second = f.ledger(f.connection());
  expect(second.readDraftReview(f.request, f.context)).toBeUndefined();
  expect(() => second.completeWithDraftReview(f.request, f.won.fence, f.context, f.candidate))
    .toThrow(TeamDraftRequestConflict);
});
