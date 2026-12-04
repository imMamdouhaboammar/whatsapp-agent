import { isRecord } from '../../../domain/sqlite-values';
import { isEpochMillis, isTeamCoordinatorId } from '../contracts';
import { verifyRoomMembership, type RoomMembershipTiming, type VerifiedRoomMembershipBinding } from './room-membership';

export interface RoomEnvelopeTiming extends RoomMembershipTiming {
  readonly maxDeliveryAgeMs: number;
}

interface PersistedDeliveryRef { readonly deliveryId: string; readonly providerMessageId: string }

export type RoomEnvelopeClassification =
  | (PersistedDeliveryRef & { kind: 'owner_candidate'; ownerPrincipalId: string; bindingRevision: number; membershipEpoch: number })
  | (PersistedDeliveryRef & { kind: 'needs_outbound_ledger' })
  | { kind: 'quarantine' }
  | { kind: 'not_command_room' };

const MAX_DELIVERY_AGE_MS = 300_000;
const GROUP_JID = /^[0-9]{5,20}(?:-[0-9]{1,20})?@g\.us$/;
const NATIVE_MESSAGE_ID = /^[A-Za-z0-9_+./:=\x2D]{1,512}$/;
const LEGACY_SYNTHETIC_MESSAGE_ID = /^msg_[0-9]+$/;

function providerId(value: unknown): value is string {
  return typeof value === 'string' && NATIVE_MESSAGE_ID.test(value) && !LEGACY_SYNTHETIC_MESSAGE_ID.test(value);
}

function counter(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/**
 * Precondition fixture only: the caller must load the current cockpit-verified binding, a complete
 * authenticated provider membership read, and authoritative persisted first-delivery provenance
 * (including the mapped account ID). Discriminators and syntax do not authenticate or deduplicate
 * arbitrary inputs. This classifies no customer route, command authority, or outgoing authorship.
 */
export function classifyRoomEnvelope(
  binding: VerifiedRoomMembershipBinding | undefined, membership: unknown, envelope: unknown, timing: RoomEnvelopeTiming,
): RoomEnvelopeClassification {
  if (!binding || !verifyRoomMembership(binding, membership, timing)
    || !Number.isSafeInteger(timing.maxDeliveryAgeMs) || timing.maxDeliveryAgeMs < 1
    || timing.maxDeliveryAgeMs > MAX_DELIVERY_AGE_MS || !isRecord(envelope)) return { kind: 'quarantine' };

  const {
    workspaceId, installationId, transportAccountId, roomJid, bindingRevision, membershipEpoch,
    source, delivery, contentKind, deliveryId, providerMessageId, canonicalParticipantId, fromMe,
    observedAt, receivedAt,
  } = envelope;

  if (source !== 'authenticated_persisted' || delivery !== 'first_live' || contentKind !== 'text'
    || workspaceId !== binding.workspaceId || installationId !== binding.installationId
    || transportAccountId !== binding.transportAccountId
    || typeof roomJid !== 'string' || !GROUP_JID.test(roomJid)
    || !counter(bindingRevision) || !counter(membershipEpoch)
    || !isTeamCoordinatorId(deliveryId) || !providerId(providerMessageId)
    || typeof fromMe !== 'boolean' || (canonicalParticipantId !== null && !isTeamCoordinatorId(canonicalParticipantId))
    || !isEpochMillis(observedAt) || !isEpochMillis(receivedAt) || observedAt > receivedAt
    || receivedAt > timing.now || timing.now - observedAt >= timing.maxDeliveryAgeMs) return { kind: 'quarantine' };

  // An authoritative different group is not the bound room. Even then, customer routing needs its own decision.
  if (roomJid !== binding.roomJid) return { kind: 'not_command_room' };
  if (bindingRevision !== binding.bindingRevision || membershipEpoch !== binding.membershipEpoch) return { kind: 'quarantine' };
  // Never attribute self traffic to a human or agent without an independent outbound-ledger match.
  if (fromMe) return { kind: 'needs_outbound_ledger', deliveryId, providerMessageId };
  if (canonicalParticipantId !== binding.ownerAccountId) return { kind: 'quarantine' };

  return {
    kind: 'owner_candidate', ownerPrincipalId: binding.ownerPrincipalId, deliveryId, providerMessageId,
    bindingRevision, membershipEpoch,
  };
}
