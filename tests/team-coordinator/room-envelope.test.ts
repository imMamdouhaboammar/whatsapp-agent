import { expect, test } from 'bun:test';
import { classifyRoomEnvelope } from '../../src/agent/team-coordinator/executive/room-envelope';
import type { VerifiedRoomMembershipBinding } from '../../src/agent/team-coordinator/executive/room-membership';

const id = () => crypto.randomUUID();

function fixture() {
  const scope = { workspaceId: id(), installationId: id(), transportAccountId: id(),
    roomJid: '120363000000000001@g.us', bindingRevision: 4, membershipEpoch: 8 };
  const binding: VerifiedRoomMembershipBinding = { ...scope, ownerPrincipalId: id(), ownerAccountId: id(), assistantAccountId: id() };
  const timing = { now: 1_800_000_000_000, maxAgeMs: 10_000, maxDeliveryAgeMs: 5_000 };
  const snapshot = { ...scope, status: 'authenticated', observedAt: timing.now - 100,
    accountIds: [binding.ownerAccountId, binding.assistantAccountId] };
  const envelope = {
    ...scope, source: 'authenticated_persisted', delivery: 'first_live', contentKind: 'text',
    deliveryId: id(), providerMessageId: 'wamid.fixture-original',
    canonicalParticipantId: binding.ownerAccountId, fromMe: false,
    observedAt: timing.now - 80, receivedAt: timing.now - 50,
  };
  return { binding, timing, snapshot, envelope };
}

test('only an exact persisted live canonical owner delivery yields a minimal candidate, not authorization', () => {
  const { binding, timing, snapshot, envelope } = fixture();
  expect(classifyRoomEnvelope(binding, snapshot, { ...envelope, rawText: 'Synthetic command fixture' }, timing))
    .toEqual({
      kind: 'owner_candidate', ownerPrincipalId: binding.ownerPrincipalId,
      deliveryId: envelope.deliveryId, providerMessageId: envelope.providerMessageId,
      bindingRevision: binding.bindingRevision, membershipEpoch: binding.membershipEpoch,
    });
  for (const canonicalParticipantId of [
    binding.assistantAccountId, id(), null, '15550100123@s.whatsapp.net', '90123@lid',
  ]) expect(classifyRoomEnvelope(binding, snapshot,
    { ...envelope, canonicalParticipantId, sender: binding.ownerAccountId, senderName: 'Director' }, timing))
    .toEqual({ kind: 'quarantine' });
});

test('exact fromMe is only eligible for future outbound ledger attribution; historically synced self traffic quarantines', () => {
  const { binding, timing, snapshot, envelope } = fixture();
  for (const canonicalParticipantId of [null, binding.assistantAccountId, binding.ownerAccountId]) {
    expect(classifyRoomEnvelope(binding, snapshot, { ...envelope, fromMe: true, canonicalParticipantId }, timing))
      .toEqual({ kind: 'needs_outbound_ledger', deliveryId: envelope.deliveryId, providerMessageId: envelope.providerMessageId });
  }
  for (const delivery of ['history', 'replay', 'cached']) expect(classifyRoomEnvelope(binding, snapshot,
    { ...envelope, fromMe: true, delivery }, timing)).toEqual({ kind: 'quarantine' });
});

test('exact known room fails closed on stale snapshots, wrong epochs, incomplete mapping, and unsupported events', () => {
  const { binding, timing, snapshot, envelope } = fixture();
  for (const candidateSnapshot of [
    undefined, { ...snapshot, status: 'cached' }, { ...snapshot, observedAt: timing.now - timing.maxAgeMs },
    { ...snapshot, accountIds: [binding.ownerAccountId] },
    { ...snapshot, accountIds: [...snapshot.accountIds, id()] },
    { ...snapshot, accountIds: [binding.ownerAccountId, binding.ownerAccountId] },
    { ...snapshot, membershipEpoch: binding.membershipEpoch - 1 },
  ]) expect(classifyRoomEnvelope(binding, candidateSnapshot, envelope, timing)).toEqual({ kind: 'quarantine' });
  expect(classifyRoomEnvelope(undefined, snapshot, envelope, timing)).toEqual({ kind: 'quarantine' });

  for (const patch of [
    { bindingRevision: binding.bindingRevision - 1 }, { membershipEpoch: binding.membershipEpoch - 1 },
    { workspaceId: id() }, { installationId: id() }, { transportAccountId: id() },
    { source: 'unverified' }, { source: false }, { deliveryId: '' }, { providerMessageId: 'msg_1800000000000' },
    { providerMessageId: '' }, { providerMessageId: 'a'.repeat(513) }, { providerMessageId: 'contains whitespace' },
    { contentKind: 'edit' }, { contentKind: 'reaction' }, { contentKind: 'unsupported' }, { fromMe: 'false' },
    { observedAt: timing.now - timing.maxDeliveryAgeMs }, { receivedAt: timing.now + 1 },
    { observedAt: envelope.receivedAt + 1 }, { delivery: 'history' }, { delivery: 'replay' },
  ]) expect(classifyRoomEnvelope(binding, snapshot, { ...envelope, ...patch }, timing)).toEqual({ kind: 'quarantine' });
  expect(classifyRoomEnvelope(binding, snapshot, envelope, { ...timing, maxDeliveryAgeMs: 0 })).toEqual({ kind: 'quarantine' });
  expect(classifyRoomEnvelope(binding, snapshot, envelope, { ...timing, maxDeliveryAgeMs: 300_001 })).toEqual({ kind: 'quarantine' });
});

test('a different authentic canonical group is only not this feature; untrusted or ambiguous rooms quarantine', () => {
  const { binding, timing, snapshot, envelope } = fixture();
  const other = { ...envelope, roomJid: '120363000000000033@g.us' };
  expect(classifyRoomEnvelope(binding, snapshot, other, timing)).toEqual({ kind: 'not_command_room' });
  for (const patch of [{ source: 'unverified' }, { workspaceId: id() },
    { roomJid: '15550100123@s.whatsapp.net' }, { roomJid: 'unknown@g.us' }, { roomJid: null }]) {
    expect(classifyRoomEnvelope(binding, snapshot, { ...other, ...patch }, timing)).toEqual({ kind: 'quarantine' });
  }
});
