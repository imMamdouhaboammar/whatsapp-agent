import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChatMessage } from '../../src/domain/types';
import { InboundJobLedger } from '../../src/domain/inbound-job-ledger';
import { ContactIdentityDirectory } from '../../src/identity/contact-directory';
import { TeamPolicyStore } from '../../src/agent/team-coordinator/policy-store';
import { TeamInboundRouter } from '../../src/agent/team-coordinator/routing';
import { TeamCoordinatorRepository } from '../../src/agent/team-coordinator/repository';

const id = () => crypto.randomUUID();
const now = 1800000000000;
const jid = '15550100123@s.whatsapp.net';
const ordinaryCustomer = '15550100124@s.whatsapp.net';
const alias = '20260702@lid';

function fixture(path = ':memory:') {
  const db = new Database(path);
  db.exec('PRAGMA foreign_keys = ON');
  const directory = new ContactIdentityDirectory({ now: () => now - 100, verifyEvidence: () => true });
  const scope = { workspaceId: id(), projectId: id(), objectiveId: id() };
  const authority = { workspaceId: scope.workspaceId, ownerId: id(), coordinatorId: id(),
    brandId: 'test-brand', transportAccountId: id() };
  const ledger = new InboundJobLedger(db);
  const tasks = new TeamCoordinatorRepository(db);
  const store = new TeamPolicyStore(db, authority, directory);
  const memberId = id();

  tasks.createProject(scope.workspaceId, scope.projectId);
  tasks.createObjective(scope);
  for (const address of [jid, alias]) directory.observeAlias({ brandId: authority.brandId, jid: address });
  directory.verifyAliasRelationship({ brandId: authority.brandId, primaryJid: jid,
    relatedJid: alias, source: 'owner_verified', evidenceRef: id() });
  store.recordEnrollment({ role: 'owner', actorId: authority.ownerId, workspaceId: scope.workspaceId }, {
    ...scope, memberId, jid, intent: 'grant', consentSource: id(), expectedRevision: 0,
  }, now - 10);

  function addTask() {
    const taskId = id();
    const criterionId = id();
    const metadata = () => ({ mutationId: id(), actorId: authority.ownerId, occurredAt: now - 1, outboxId: id() });
    tasks.commitTask({ kind: 'create', task: { ...scope, id: taskId, assigneeId: memberId, title: 'Synthetic task',
      dueAt: null, zone: 'UTC', state: 'proposed', health: 'unknown', revision: 0, criteriaIds: [criterionId] },
    criteria: [{ ...scope, id: criterionId, taskId, reviewerId: authority.ownerId, verification: 'reviewer_evidence' }],
    ...metadata() });
    tasks.commitTask({ ...scope, kind: 'transition', taskId,
      command: { kind: 'assign', expectedRevision: 0 }, ...metadata() });
    return taskId;
  }

  function inbound(chatId = jid, patch: Partial<ChatMessage> = {}) {
    const message: ChatMessage = { id: id(), chatId, sender: chatId, text: 'Synthetic update',
      timestamp: now, isFromMe: false, type: 'text', nativeMessageId: id(), ...patch };
    const { job } = ledger.createJob(message, now);
    const claim = ledger.claim(job.id, 'test-worker', now);
    if (!claim) throw new Error('synthetic job not claimed');
    return { jobId: claim.id, claimOwner: 'test-worker', attempt: claim.attemptCount,
      providerMessageId: message.nativeMessageId ?? '', chatId, participantId: message.sender, historical: false,
      transportAccountId: authority.transportAccountId };
  }

  return { router: new TeamInboundRouter(db, store, directory), db, ledger, store, scope, authority, directory, tasks, memberId, addTask, inbound,
    close: () => { directory.close(); db.close(); } };
}

test('routes one exact verified live member delivery once, even with a new router', () => {
  const f = fixture();
  try {
    const taskId = f.addTask();
    const receipt = f.inbound();
    expect(f.router.consume({ ...receipt, providerMessageId: id() }, now)).toEqual({ kind: 'ignored' });
    expect(f.router.consume(receipt, now)).toEqual({ kind: 'team', ...f.scope, taskId, memberId: f.memberId, taskRevision: 1, enrollmentRevision: 1 });
    const other = new TeamInboundRouter(f.db, f.store, f.directory);
    expect(other.consume(receipt, now)).toEqual({ kind: 'duplicate' });
  } finally { f.close(); }
});

test('does not choose between two open tasks or change either task or its outbox', () => {
  const f = fixture();
  try {
    const a = f.addTask();
    const b = f.addTask();
    const count = () => f.db.query('SELECT count(*) AS n FROM tc_outbox').get();
    const before = count();
    const receipt = f.inbound();
    expect(f.router.consume(receipt, now)).toEqual({ kind: 'unresolved' });
    expect(f.router.consume(receipt, now)).toEqual({ kind: 'duplicate' });
    expect(f.tasks.getTask(f.scope, a)?.revision).toBe(1);
    expect(f.tasks.getTask(f.scope, b)?.revision).toBe(1);
    expect(count()).toEqual(before);
  } finally { f.close(); }
});

test('history, self and stale claims are ignored; an ordinary customer stays with existing routing', () => {
  const f = fixture();
  try {
    f.addTask();
    expect(f.router.consume({ ...f.inbound(), historical: true }, now)).toEqual({ kind: 'ignored' });
    expect(f.router.consume(f.inbound(jid, { isFromMe: true }), now)).toEqual({ kind: 'ignored' });
    const stale = f.inbound();
    expect(f.router.consume(stale, now + 30000)).toEqual({ kind: 'ignored' });
    const customer = f.inbound(ordinaryCustomer);
    expect(f.router.consume(customer, now)).toEqual({ kind: 'customer' });
    expect(f.ledger.getJob(customer.jobId)?.state).toBe('claimed');
  } finally { f.close(); }
});


test('requires persisted provider provenance and does not guess quoted task correlation', () => {
  const f = fixture();
  try {
    f.addTask();
    const oldMessage = f.inbound(jid, { timestamp: now - 20 });
    expect(f.router.consume(oldMessage, now)).toEqual({ kind: 'unresolved' });
    const quoted = f.inbound(jid, { replyToId: id() });
    expect(f.router.consume(quoted, now)).toEqual({ kind: 'unresolved' });
    const message = f.inbound(jid, { nativeMessageId: undefined });
    const fakeProof = { ...message, providerMessageId: id() };
    expect(f.router.consume(fakeProof, now)).toEqual({ kind: 'ignored' });
    const live = f.inbound();
    expect(f.router.consume({ ...live, transportAccountId: id() }, now)).toEqual({ kind: 'ignored' });
    expect(f.router.consume({ ...live, claimOwner: 'wrong-worker' }, now)).toEqual({ kind: 'ignored' });
  } finally { f.close(); }
});

test('never returns an enrolled but revoked participant to customer routing', () => {
  const f = fixture();
  try {
    f.addTask();
    f.store.recordEnrollment({
      role: 'owner', actorId: f.authority.ownerId, workspaceId: f.scope.workspaceId,
    }, { ...f.scope, memberId: f.memberId, jid, intent: 'revoke', consentSource: id(), expectedRevision: 1 }, now);
    expect(f.router.consume(f.inbound(), now)).toEqual({ kind: 'unresolved' });
  } finally { f.close(); }
});


test('holds a known enrolled address out of customer routing when identity cannot be resolved', () => {
  const f = fixture();
  const unavailableIdentity = new ContactIdentityDirectory();
  try {
    f.addTask();
    const router = new TeamInboundRouter(f.db, f.store, unavailableIdentity);
    expect(router.consume(f.inbound(), now)).toEqual({ kind: 'unresolved' });
  } finally { unavailableIdentity.close(); f.close(); }
});

test.each(['unchanged', 'revoked', 'revised'] as const)(
  'restarts SQLite and preserves only a still-current recorded route: %s',
  (scenario) => {
    const temp = mkdtempSync(join(tmpdir(), 'tc-routing-'));
    const path = join(temp, 'routing.sqlite');
    const f = fixture(path);
    let restored: Database | undefined;
    try {
      const taskId = f.addTask();
      const delivery = f.inbound();
      const first = f.router.consume(delivery, now);
      expect(first.kind).toBe('team');
      f.db.close();

      restored = new Database(path);
      restored.exec('PRAGMA foreign_keys = ON');
      const ledger = new InboundJobLedger(restored);
      const store = new TeamPolicyStore(restored, f.authority, f.directory);
      const tasks = new TeamCoordinatorRepository(restored);
      const router = new TeamInboundRouter(restored, store, f.directory);
      const resumedAt = now + 30000;
      if (scenario === 'revoked') {
        store.recordEnrollment({
          role: 'owner', actorId: f.authority.ownerId, workspaceId: f.scope.workspaceId,
        }, { ...f.scope, memberId: f.memberId, jid, intent: 'revoke', consentSource: id(), expectedRevision: 1 }, resumedAt);
      } else if (scenario === 'revised') {
        tasks.commitTask({ ...f.scope, kind: 'transition', taskId,
          command: { kind: 'start', expectedRevision: 1 },
          mutationId: id(), actorId: f.authority.ownerId, occurredAt: resumedAt, outboxId: id() });
      }
      const count = () => restored?.query('SELECT count(*) AS n FROM tc_outbox').get();
      const before = count();
      expect(router.consume(delivery, resumedAt)).toEqual({ kind: 'ignored' });
      expect(ledger.recoverExpiredLeases(resumedAt)).toBe(1);
      const claim = ledger.claim(delivery.jobId, 'replacement-worker', resumedAt);
      if (!claim) throw new Error('durable job was not reclaimed');
      const reclaim = { ...delivery, claimOwner: 'replacement-worker', attempt: claim.attemptCount };
      expect(router.consume(delivery, resumedAt)).toEqual({ kind: 'ignored' });
      expect(router.consume(reclaim, resumedAt)).toEqual(scenario === 'unchanged' ? first : { kind: 'unresolved' });
      expect(router.consume(reclaim, resumedAt)).toEqual({ kind: 'duplicate' });
      expect(count()).toEqual(before);
      expect(ledger.getJob(delivery.jobId)?.state).toBe('claimed');
    } finally {
      if (restored) restored.close();
      else f.db.close();
      f.directory.close();
      rmSync(temp, { recursive: true, force: true });
    }
  },
);
