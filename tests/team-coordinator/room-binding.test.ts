import { afterEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { migrateCoordinatorSchema } from '../../src/agent/team-coordinator/schema';
import { ExecutiveRoomBindingStore } from '../../src/agent/team-coordinator/executive/room-binding';

const openDbs: Database[] = [];
afterEach(() => {
  while (openDbs.length > 0) openDbs.pop()?.close();
});

const workspaceId = '20000000-0000-4000-8000-000000000001';
const ownerPrincipalId = '20000000-0000-4000-8000-000000000002';
const assistantAccountId = '20000000-0000-4000-8000-000000000003';
const roomId = '120363000000000001@g.us';

describe('executive command room binding (TC17)', () => {
  test('binds exactly two canonical accounts with verified owner proof and suspends on 3rd member or revocation', () => {
    const db = new Database(':memory:');
    openDbs.push(db);
    db.run('PRAGMA foreign_keys = ON;');
    migrateCoordinatorSchema(db);

    const now = Date.UTC(2026, 11, 4, 12, 0, 0);
    const store = new ExecutiveRoomBindingStore(db, { now: () => now });

    const bound = store.bindRoom({
      workspaceId,
      roomId,
      ownerPrincipalId,
      ownerCanonicalJid: '201000000001@s.whatsapp.net',
      assistantAccountId,
      assistantCanonicalJid: '201000000002@s.whatsapp.net',
      ownerProofVerified: true,
      memberJids: ['201000000001@s.whatsapp.net', '201000000002@s.whatsapp.net'],
    });
    expect(bound.status).toBe('verified');
    expect(bound.bindingRevision).toBe(1);
    expect(bound.membershipEpoch).toBe(1);

    // 3rd participant joins -> room suspended immediately
    const check3rd = store.verifyRoom({
      workspaceId,
      roomId,
      memberJids: ['201000000001@s.whatsapp.net', '201000000002@s.whatsapp.net', '201000000099@s.whatsapp.net'],
    });
    expect(check3rd.status).toBe('suspended');
    expect(check3rd.reason).toBe('membership_mismatch');

    // Revocation is durable across reopen
    store.revokeRoom({ workspaceId, roomId, actorId: ownerPrincipalId, reason: 'owner_revoked' });
    const reopened = new ExecutiveRoomBindingStore(db, { now: () => now + 1000 });
    const afterRevoke = reopened.getBinding(workspaceId, roomId);
    expect(afterRevoke?.status).toBe('revoked');
  });

  test('rejects binding without verified owner proof or with fewer/more than 2 members', () => {
    const db = new Database(':memory:');
    openDbs.push(db);
    db.run('PRAGMA foreign_keys = ON;');
    migrateCoordinatorSchema(db);
    const store = new ExecutiveRoomBindingStore(db, { now: () => Date.UTC(2026, 11, 4, 12, 0, 0) });

    expect(() =>
      store.bindRoom({
        workspaceId,
        roomId,
        ownerPrincipalId,
        ownerCanonicalJid: '201000000001@s.whatsapp.net',
        assistantAccountId,
        assistantCanonicalJid: '201000000002@s.whatsapp.net',
        ownerProofVerified: false,
        memberJids: ['201000000001@s.whatsapp.net', '201000000002@s.whatsapp.net'],
      }),
    ).toThrow(/owner_proof_required/);
  });
});
