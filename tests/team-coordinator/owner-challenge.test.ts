import { Database } from 'bun:sqlite';
import { afterEach, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TeamOwnerChallengeStore, type OwnerChallengeBinding } from '../../src/agent/team-coordinator/executive/owner-challenge';

const id = () => crypto.randomUUID();
const now = 1_800_000_000_000;
const cleanup: (() => void)[] = [];
afterEach(() => { for (const close of cleanup.splice(0).toReversed()) close(); });

function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'tc-owner-proof-'));
  cleanup.push(() => rmSync(home, { recursive: true, force: true }));
  const scope = { workspaceId: id(), installationId: id(), transportAccountId: id() };
  const binding = { ...scope, ownerPrincipalId: id(), personalAccountId: id(), assistantAccountId: id(), bindingRevision: 1 };
  let current: OwnerChallengeBinding | undefined = binding;
  const cockpit = { ...scope, status: 'verified_owner' as const, ownerPrincipalId: binding.ownerPrincipalId };
  const inbound = { ...scope, status: 'authenticated_live_direct' as const, bindingRevision: 1,
    participantAccountId: binding.personalAccountId, providerMessageId: 'synthetic-message-receipt', observedAt: now + 1 };
  const open = () => {
    const db = new Database(join(home, 'owner-challenge.db'));
    let closed = false;
    const close = () => {
      if (!closed) db.close();
      closed = true;
    };
    cleanup.push(close);
    const store = new TeamOwnerChallengeStore(db, (candidate, handle) => {
      expect(handle).toBe(db);
      expect(handle.inTransaction).toBe(true);
      return candidate.workspaceId === scope.workspaceId && candidate.installationId === scope.installationId
        && candidate.transportAccountId === scope.transportAccountId ? current : undefined;
    });
    return { db, store, close };
  };
  return { cockpit, inbound, binding, open, setBinding: (next?: OwnerChallengeBinding) => { current = next; } };
}

function requireIssue(f: ReturnType<typeof fixture>, store: TeamOwnerChallengeStore, ttlMs = 120_000) {
  const issued = store.issue(f.cockpit, now, ttlMs);
  if (!issued) throw new Error('fixture issue failed');
  return issued;
}

test('commits only a digest; exact live proof consumes once across another connection and reopen', () => {
  const f = fixture();
  const original = f.open();
  const challenge = requireIssue(f, original.store);
  expect(challenge.token).toMatch(/^[0-9a-f]{64}$/);
  expect(challenge.expiresAt).toBe(now + 120_000);
  const rows = JSON.stringify(original.db.query('SELECT * FROM tc_owner_challenge_slots').all());
  expect(rows).not.toContain(challenge.token);
  expect(rows).toContain(createHash('sha256').update(challenge.token, 'hex').digest('hex'));
  const replica = f.open();
  expect(replica.store.consume(f.inbound, challenge, now + 1)).toBe(true);
  expect(original.store.consume(f.inbound, challenge, now + 1)).toBe(false);
  original.close();
  replica.close();
  expect(f.open().store.consume(f.inbound, challenge, now + 2)).toBe(false);
});

test('rejects unverified cockpit or stale canonical binding, historical live proofs, and unrelated scope', () => {
  const f = fixture();
  const { store } = f.open();
  expect(store.issue({ ...f.cockpit, ownerPrincipalId: id() }, now, 10_000)).toBeUndefined();
  f.setBinding({ ...f.binding, assistantAccountId: f.binding.personalAccountId });
  expect(store.issue(f.cockpit, now, 10_000)).toBeUndefined();
  f.setBinding(f.binding);
  const challenge = requireIssue(f, store);
  for (const patch of [{ status: 'history' }, { status: 'group' }, { participantAccountId: f.binding.assistantAccountId },
    { participantAccountId: '15550100123@s.whatsapp.net' }, { installationId: id() }, { workspaceId: id() },
    { transportAccountId: id() }, { bindingRevision: 0 }, { providerMessageId: '' }, { observedAt: now - 1 },
    { observedAt: now + 2 }]) {
    expect(store.consume({ ...f.inbound, ...patch }, challenge, now + 1)).toBe(false);
  }
  f.setBinding({ ...f.binding, bindingRevision: 2 });
  expect(store.consume(f.inbound, challenge, now + 1)).toBe(false);
  f.setBinding();
  expect(store.consume(f.inbound, challenge, now + 1)).toBe(false);
  f.setBinding(f.binding);
  expect(store.consume(f.inbound, challenge, now + 1)).toBe(true);
});

test('bounds TTL, exact-scope matching attempts, reissue cooldown, and rejects stale public IDs', () => {
  const f = fixture();
  const { store } = f.open();
  for (const ttl of [0, -1, 300_001, 0.1, NaN]) expect(store.issue(f.cockpit, now, ttl)).toBeUndefined();
  const challenge = requireIssue(f, store);
  expect(store.issue(f.cockpit, now + 60_000, 10_000)).toBeUndefined();
  for (let count = 0; count < 5; count++) {
    expect(store.consume(f.inbound, { ...challenge, token: '0'.repeat(64) }, now + 1)).toBe(false);
  }
  expect(f.open().store.consume(f.inbound, challenge, now + 1)).toBe(false);
  expect(store.issue(f.cockpit, now + 59_999, 10_000)).toBeUndefined();
  const later = store.issue(f.cockpit, now + 60_000, 10_000);
  if (!later) throw new Error('fixture reissue failed');
  const inbound = { ...f.inbound, observedAt: now + 60_001 };
  expect(store.consume(inbound, challenge, now + 60_001)).toBe(false);
  expect(store.consume(inbound, later, later.expiresAt)).toBe(false);
});

test('never returns issuance or proof under a caller transaction that can still roll back', () => {
  const f = fixture();
  const { db, store } = f.open();
  db.exec('BEGIN IMMEDIATE');
  expect(store.issue(f.cockpit, now, 10_000)).toBeUndefined();
  db.exec('ROLLBACK');
  const challenge = requireIssue(f, store);
  db.exec('BEGIN IMMEDIATE');
  expect(store.consume(f.inbound, challenge, now + 1)).toBe(false);
  db.exec('ROLLBACK');
  expect(store.consume(f.inbound, challenge, now + 1)).toBe(true);
});

test('only a committed success is a bounded exact-owner receipt across reopen', () => {
  const f = fixture();
  const original = f.open();
  const proof = requireIssue(f, original.store);
  expect(original.store.readVerifiedProof(f.cockpit, now)).toBeUndefined();
  expect(original.store.consume(f.inbound, proof, now + 1)).toBe(true);
  original.close();
  const { store, db } = f.open();
  const expected = { id: proof.id, expiresAt: proof.expiresAt };
  expect(store.readVerifiedProof(f.cockpit, now + 2)).toEqual(expected);
  expect(store.readVerifiedProof(f.cockpit, now)).toBeUndefined();
  expect(store.readVerifiedProof(f.cockpit, proof.expiresAt)).toBeUndefined();
  expect(store.readVerifiedProof({ ...f.cockpit, ownerPrincipalId: id() }, now + 2)).toBeUndefined();
  expect(store.readVerifiedProof({ ...f.cockpit, workspaceId: id() }, now + 2)).toBeUndefined();
  db.exec('BEGIN');
  expect(store.readVerifiedProof(f.cockpit, now + 2)).toBeUndefined();
  db.exec('ROLLBACK');
  for (const binding of [{ ...f.binding, bindingRevision: 2 }, { ...f.binding, personalAccountId: id() },
    { ...f.binding, assistantAccountId: id() }, undefined]) {
    f.setBinding(binding);
    expect(store.readVerifiedProof(f.cockpit, now + 2)).toBeUndefined();
  }
  f.setBinding(f.binding);
  expect(store.issue(f.cockpit, now + 60_000, 10_000)).toBeDefined();
  expect(store.readVerifiedProof(f.cockpit, now + 60_001)).toBeUndefined();
});

test('exhausted and legacy cleared slots are not proof', () => {
  const f = fixture();
  const { store, db } = f.open();
  const proof = requireIssue(f, store);
  for (let i = 0; i < 5; i++) {
    expect(store.consume(f.inbound, { ...proof, token: '0'.repeat(64) }, now + 1)).toBe(false);
  }
  expect(store.readVerifiedProof(f.cockpit, now + 2)).toBeUndefined();
  // An install from before the success table also predates schema versions (#248), so its baseline runs again.
  db.exec("DROP TABLE IF EXISTS tc_owner_challenge_success; DELETE FROM schema_migrations WHERE store = 'team_coordinator.owner_challenge'");
  expect(f.open().store.readVerifiedProof(f.cockpit, now + 2)).toBeUndefined();
});

test('an interrupted receipt write rolls back challenge consumption', () => {
  const f = fixture();
  const { store, db } = f.open();
  const proof = requireIssue(f, store);
  db.exec(`CREATE TEMP TRIGGER fail_proof BEFORE INSERT ON tc_owner_challenge_success
    BEGIN SELECT RAISE(ABORT, 'synthetic receipt failure'); END`);
  expect(() => store.consume(f.inbound, proof, now + 1)).toThrow('synthetic receipt failure');
  expect(store.readVerifiedProof(f.cockpit, now + 2)).toBeUndefined();
  db.exec('DROP TRIGGER fail_proof');
  expect(store.consume(f.inbound, proof, now + 2)).toBe(true);
  expect(store.readVerifiedProof(f.cockpit, now + 2)).toEqual({ id: proof.id, expiresAt: proof.expiresAt });
});
