import { isRecord } from '../../../domain/sqlite-values';
import { isEpochMillis, isTeamCoordinatorId } from '../contracts';

interface RoomMembershipScope {
  readonly workspaceId: string;
  readonly installationId: string;
  readonly transportAccountId: string;
  readonly roomJid: string;
  readonly bindingRevision: number;
  readonly membershipEpoch: number;
}

/** Load the current cockpit-verified binding and counters from trusted state, never from a room message. */
export interface VerifiedRoomMembershipBinding extends RoomMembershipScope {
  readonly ownerPrincipalId: string;
  /** Opaque account IDs from the installation's trusted canonical identity mapping, not PN/LID strings. */
  readonly ownerAccountId: string;
  readonly assistantAccountId: string;
}

/** Only an authenticated provider adapter may supply this result after a complete authoritative membership read. */
export interface AuthenticatedRoomMembershipSnapshot extends RoomMembershipScope {
  readonly status: 'authenticated';
  readonly observedAt: number;
  readonly accountIds: readonly string[];
}

export interface RoomMembershipTiming {
  readonly now: number;
  readonly maxAgeMs: number;
}

// Conservative programmatic ceiling, not a provider freshness guarantee. The caller must choose a bound.
const MAX_SNAPSHOT_AGE_MS = 300_000;
const GROUP_JID = /^[0-9]{5,20}(?:-[0-9]{1,20})?@g\.us$/;
const isCounter = (value: number): boolean => Number.isSafeInteger(value) && value >= 0;

/**
 * Checks one already-authenticated snapshot against one current binding. The discriminator does not
 * authenticate input: call only from a trusted adapter with its authoritative scope, epoch and time.
 * No transport integration, room activation, command authorization, send fence or step-up is implied.
 */
export function verifyRoomMembership(
  binding: VerifiedRoomMembershipBinding,
  snapshot: unknown,
  timing: RoomMembershipTiming,
): boolean {
  if (!isRecord(binding) || !isRecord(timing) || !isRecord(snapshot)
    || ![binding.workspaceId, binding.installationId, binding.transportAccountId, binding.ownerPrincipalId,
      binding.ownerAccountId, binding.assistantAccountId].every(isTeamCoordinatorId)
    || typeof binding.roomJid !== 'string' || !GROUP_JID.test(binding.roomJid)
    || !isCounter(binding.bindingRevision) || !isCounter(binding.membershipEpoch)
    || binding.ownerAccountId === binding.assistantAccountId) return false;

  if (snapshot.status !== 'authenticated' || snapshot.workspaceId !== binding.workspaceId
    || snapshot.installationId !== binding.installationId || snapshot.transportAccountId !== binding.transportAccountId
    || snapshot.roomJid !== binding.roomJid || snapshot.bindingRevision !== binding.bindingRevision
    || snapshot.membershipEpoch !== binding.membershipEpoch) return false;

  const { observedAt, accountIds } = snapshot;
  const { now, maxAgeMs } = timing;
  if (!isEpochMillis(now) || !Number.isSafeInteger(maxAgeMs) || maxAgeMs < 1 || maxAgeMs > MAX_SNAPSHOT_AGE_MS
    || !isEpochMillis(observedAt) || observedAt > now || now - observedAt >= maxAgeMs
    || !Array.isArray(accountIds) || accountIds.length !== 2) return false;
  const [first, second] = accountIds as readonly unknown[];
  return (first === binding.ownerAccountId && second === binding.assistantAccountId)
    || (first === binding.assistantAccountId && second === binding.ownerAccountId);
}
