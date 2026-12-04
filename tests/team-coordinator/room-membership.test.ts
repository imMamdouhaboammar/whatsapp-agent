import { expect, test } from 'bun:test';
import { verifyRoomMembership } from '../../src/agent/team-coordinator/executive/room-membership';

const id = () => crypto.randomUUID();

function fixture() {
  const room = { workspaceId: id(), installationId: id(), transportAccountId: id(),
    roomJid: '120363000000000001@g.us', bindingRevision: 4, membershipEpoch: 8 };
  const binding = { ...room, ownerPrincipalId: id(), ownerAccountId: id(), assistantAccountId: id() };
  const timing = { now: 1_800_000_000_000, maxAgeMs: 20_000 };
  const snapshot = {
    ...room, status: 'authenticated', observedAt: timing.now - 100,
    accountIds: [binding.assistantAccountId, binding.ownerAccountId],
  };
  return { binding, timing, snapshot };
}

test('requires precisely the currently bound owner and assistant canonical accounts without relying on order', () => {
  const { binding, timing, snapshot } = fixture();
  expect(verifyRoomMembership(binding, snapshot, timing)).toBe(true);
  expect(verifyRoomMembership(binding, { ...snapshot, accountIds: snapshot.accountIds.toReversed() }, timing)).toBe(true);
});

test('rejects absent, unavailable, partial, third, repeated, unmapped, and malformed membership', () => {
  const { binding, timing, snapshot } = fixture();
  const [assistant, owner] = snapshot.accountIds;
  for (const value of [undefined, null, false, { ...snapshot, status: 'unavailable' }, { ...snapshot, status: 'cached' }]) {
    expect(verifyRoomMembership(binding, value, timing)).toBe(false);
  }
  for (const accountIds of [Array.from({ length: 2 }), [], [assistant], [assistant, owner, id()], [owner, owner],
    [assistant, id()], [assistant, '15550100123@s.whatsapp.net'], [assistant, '10123@lid'], [assistant, { id: owner }]]) {
    expect(verifyRoomMembership(binding, { ...snapshot, accountIds }, timing)).toBe(false);
  }
  expect(verifyRoomMembership({ ...binding, ownerAccountId: binding.assistantAccountId }, snapshot, timing)).toBe(false);
  expect(verifyRoomMembership({ ...binding, ownerPrincipalId: '' }, snapshot, timing)).toBe(false);
});

test('matches installation, account, workspace, exact group JID, binding revision and membership epoch', () => {
  const { binding, timing, snapshot } = fixture();
  for (const patch of [{ workspaceId: id() }, { installationId: id() }, { transportAccountId: id() },
    { roomJid: '120363000000000002@g.us' }, { bindingRevision: 3 }, { bindingRevision: 5 },
    { membershipEpoch: 7 }, { membershipEpoch: 9 }]) {
    expect(verifyRoomMembership(binding, { ...snapshot, ...patch }, timing)).toBe(false);
  }
  for (const patch of [{ roomJid: '15550100123@s.whatsapp.net' }, { roomJid: 'not-a-group@g.us' },
    { bindingRevision: -1 }, { membershipEpoch: 0.5 }, { membershipEpoch: Number.MAX_SAFE_INTEGER + 1 }]) {
    expect(verifyRoomMembership({ ...binding, ...patch }, { ...snapshot, ...patch }, timing)).toBe(false);
  }
});

test('requires a fresh non-future timestamp and an explicit valid freshness policy', () => {
  const { binding, timing, snapshot } = fixture();
  expect(verifyRoomMembership(binding, { ...snapshot, observedAt: timing.now }, timing)).toBe(true);
  expect(verifyRoomMembership(binding, { ...snapshot, observedAt: timing.now - timing.maxAgeMs + 1 }, timing)).toBe(true);
  for (const observedAt of [timing.now - timing.maxAgeMs, timing.now - timing.maxAgeMs - 1, timing.now + 1, -1, NaN, '1800000000000']) {
    expect(verifyRoomMembership(binding, { ...snapshot, observedAt }, timing)).toBe(false);
  }
  for (const maxAgeMs of [0, 0.1, -1, NaN, Infinity, 300_001]) {
    expect(verifyRoomMembership(binding, snapshot, { ...timing, maxAgeMs })).toBe(false);
  }
  expect(verifyRoomMembership(binding, snapshot, { ...timing, now: -1 })).toBe(false);
});
