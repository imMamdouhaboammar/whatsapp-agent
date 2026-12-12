import type { Database } from 'bun:sqlite';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { isRecord, sqliteTransaction } from '../../../domain/sqlite-values';
import { isEpochMillis, isTeamCoordinatorId } from '../contracts';
import { runMigrations } from '../../../persistence/sqlite/migrations';

interface InstallationScope {
  readonly workspaceId: string;
  readonly installationId: string;
  readonly transportAccountId: string;
}

/** Load the exact current setup prospect from trusted state; this is not a verified room binding. */
export interface OwnerChallengeBinding extends InstallationScope {
  readonly ownerPrincipalId: string;
  readonly personalAccountId: string;
  readonly assistantAccountId: string;
  readonly bindingRevision: number;
}

/** Only a host with a verified cockpit credential may supply this principal. */
export interface VerifiedCockpitChallengePrincipal extends InstallationScope {
  readonly status: 'verified_owner';
  readonly ownerPrincipalId: string;
}

/** Only trusted ingress may supply a live, deduplicated direct-message origin; never build it from the message text. */
export interface AuthenticatedChallengeInbound extends InstallationScope {
  readonly status: 'authenticated_live_direct';
  readonly participantAccountId: string;
  readonly bindingRevision: number;
  readonly providerMessageId: string;
  readonly observedAt: number;
}

export interface OwnerChallengeProof { readonly id: string; readonly token: string }
export interface IssuedOwnerChallenge extends OwnerChallengeProof { readonly expiresAt: number }
export interface VerifiedOwnerChallengeReceipt { readonly id: string; readonly expiresAt: number }

type CurrentBinding = (scope: InstallationScope, db: Database) => OwnerChallengeBinding | undefined;
interface ChallengeRow {
  challenge_id: string;
  digest: string | null;
  owner_id: string;
  personal_account_id: string;
  assistant_account_id: string;
  binding_revision: number;
  issued_at: number;
  expires_at: number;
  attempts: number;
}

const TTL_MAX_MS = 300_000;
const ISSUE_COOLDOWN_MS = 60_000;
const MAX_ATTEMPTS = 5;
const TOKEN_PATTERN = /^[a-f0-9]{64}$/;
const MESSAGE_ID_PATTERN = /^[!-~]{1,256}$/;
const schema = `
  CREATE TABLE IF NOT EXISTS tc_owner_challenge_slots (
    workspace_id TEXT NOT NULL, installation_id TEXT NOT NULL, transport_account_id TEXT NOT NULL,
    challenge_id TEXT NOT NULL, digest TEXT, owner_id TEXT NOT NULL,
    personal_account_id TEXT NOT NULL, assistant_account_id TEXT NOT NULL, binding_revision INTEGER NOT NULL,
    issued_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, attempts INTEGER NOT NULL,
    PRIMARY KEY (workspace_id, installation_id, transport_account_id)
  ) STRICT, WITHOUT ROWID;
  -- A cleared legacy slot might have exhausted its attempts. Do not backfill proof.
  CREATE TABLE IF NOT EXISTS tc_owner_challenge_success (
    workspace_id TEXT NOT NULL, installation_id TEXT NOT NULL, transport_account_id TEXT NOT NULL,
    challenge_id TEXT NOT NULL, verified_at INTEGER NOT NULL,
    PRIMARY KEY (workspace_id, installation_id, transport_account_id)
  ) STRICT, WITHOUT ROWID
`;

function scopeKey(scope: InstallationScope): [string, string, string] {
  return [scope.workspaceId, scope.installationId, scope.transportAccountId];
}

function scopeMatches(a: InstallationScope, b: InstallationScope): boolean {
  return a.workspaceId === b.workspaceId && a.installationId === b.installationId && a.transportAccountId === b.transportAccountId;
}

function scoped(value: unknown): value is InstallationScope {
  return isRecord(value) && [value.workspaceId, value.installationId, value.transportAccountId].every(isTeamCoordinatorId);
}

const tokenDigest = (token: string) => createHash('sha256').update(token, 'hex').digest();

/**
 * Stores one proof slot per trusted installation scope. Authentication, clock, and scope come from
 * the host. Returning true means one matching proof committed, not a credential or command authorization.
 * No actual provider transport, room state, grant, or sending is implemented.
 */
export class TeamOwnerChallengeStore {
  constructor(private readonly db: Database, private readonly readCurrentBinding: CurrentBinding) {
    if (db.inTransaction) throw new Error('Owner challenge setup requires a standalone connection transaction');
    runMigrations(db, 'team_coordinator.owner_challenge', [{ version: 1, name: 'baseline', up: () => { db.exec(schema); } }]);
  }

  issue(owner: VerifiedCockpitChallengePrincipal, now: number, ttlMs: number): IssuedOwnerChallenge | undefined {
    if (!scoped(owner) || owner.status !== 'verified_owner' || !isTeamCoordinatorId(owner.ownerPrincipalId)
      || !isEpochMillis(now) || !Number.isSafeInteger(ttlMs) || ttlMs < 1 || ttlMs > TTL_MAX_MS
      || !isEpochMillis(now + ttlMs) || this.db.inTransaction) return undefined;
    return sqliteTransaction(this.db, 'immediate', () => {
      const binding = this.current(owner);
      if (!binding || binding.ownerPrincipalId !== owner.ownerPrincipalId) return undefined;
      const slot = this.readSlot(owner);
      if (slot && (now - slot.issued_at < ISSUE_COOLDOWN_MS
        || (slot.expires_at > now && slot.digest !== null && slot.attempts < MAX_ATTEMPTS))) return undefined;

      const id = crypto.randomUUID();
      const token = randomBytes(32).toString('hex');
      const expiresAt = now + ttlMs;
      const { changes } = this.db.query(`
        INSERT INTO tc_owner_challenge_slots (
          workspace_id, installation_id, transport_account_id, challenge_id, digest, owner_id, personal_account_id,
          assistant_account_id, binding_revision, issued_at, expires_at, attempts
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
        ON CONFLICT (workspace_id, installation_id, transport_account_id) DO UPDATE SET
          challenge_id=excluded.challenge_id, digest=excluded.digest, owner_id=excluded.owner_id,
          personal_account_id=excluded.personal_account_id, assistant_account_id=excluded.assistant_account_id,
          binding_revision=excluded.binding_revision, issued_at=excluded.issued_at, expires_at=excluded.expires_at, attempts=0
      `).run(...scopeKey(binding), id, tokenDigest(token).toString('hex'), binding.ownerPrincipalId, binding.personalAccountId,
        binding.assistantAccountId, binding.bindingRevision, now, expiresAt);
      if (changes !== 1) return undefined;
      this.db.query(`
        DELETE FROM tc_owner_challenge_success WHERE workspace_id=? AND installation_id=? AND transport_account_id=?
      `).run(...scopeKey(binding));
      return { id, token, expiresAt };
    });
  }

  consume(inbound: unknown, proof: unknown, now: number): boolean {
    if (!isRecord(inbound) || !scoped(inbound) || inbound.status !== 'authenticated_live_direct'
      || typeof inbound.providerMessageId !== 'string' || !MESSAGE_ID_PATTERN.test(inbound.providerMessageId)
      || !isEpochMillis(now) || !isEpochMillis(inbound.observedAt) || inbound.observedAt > now
      || !isRecord(proof) || !isTeamCoordinatorId(proof.id) || typeof proof.token !== 'string'
      || !TOKEN_PATTERN.test(proof.token) || this.db.inTransaction) return false;
    const { id, token } = proof;
    const { observedAt } = inbound;
    return sqliteTransaction(this.db, 'immediate', () => {
      const binding = this.current(inbound);
      if (!binding || inbound.participantAccountId !== binding.personalAccountId
        || inbound.bindingRevision !== binding.bindingRevision) return false;
      const slot = this.readSlot(binding);
      if (!slot || slot.challenge_id !== id || !slot.digest || !TOKEN_PATTERN.test(slot.digest)
        || slot.binding_revision !== binding.bindingRevision || slot.owner_id !== binding.ownerPrincipalId
        || slot.personal_account_id !== binding.personalAccountId || slot.assistant_account_id !== binding.assistantAccountId
        || observedAt < slot.issued_at || now >= slot.expires_at || slot.attempts >= MAX_ATTEMPTS) return false;

      const matches = timingSafeEqual(tokenDigest(token), Buffer.from(slot.digest, 'hex'));
      const digest = matches || slot.attempts + 1 === MAX_ATTEMPTS ? null : slot.digest;
      const { changes } = this.db.query(`
        UPDATE tc_owner_challenge_slots SET digest = ?, attempts = attempts + 1
        WHERE workspace_id = ? AND installation_id = ? AND transport_account_id = ? AND challenge_id = ?
      `).run(digest, ...scopeKey(binding), id);
      if (!matches || changes !== 1) return false;
      this.db.query(`
        INSERT INTO tc_owner_challenge_success (workspace_id, installation_id, transport_account_id, challenge_id, verified_at)
        VALUES (?, ?, ?, ?, ?)
      `).run(...scopeKey(binding), id, now);
      return true;
    });
  }

  /** Read-only evidence of the prerequisite. This does not authenticate commands or bind a room. */
  readVerifiedProof(owner: VerifiedCockpitChallengePrincipal, now: number): VerifiedOwnerChallengeReceipt | undefined {
    if (!scoped(owner) || owner.status !== 'verified_owner' || !isTeamCoordinatorId(owner.ownerPrincipalId)
      || !isEpochMillis(now) || this.db.inTransaction) return undefined;
    return sqliteTransaction(this.db, 'deferred', () => {
      const binding = this.current(owner);
      if (!binding || binding.ownerPrincipalId !== owner.ownerPrincipalId) return undefined;
      const slot = this.readSlot(binding);
      if (!slot || slot.digest !== null || !isTeamCoordinatorId(slot.challenge_id)
        || slot.owner_id !== binding.ownerPrincipalId || slot.personal_account_id !== binding.personalAccountId
        || slot.assistant_account_id !== binding.assistantAccountId || slot.binding_revision !== binding.bindingRevision
        || !isEpochMillis(slot.expires_at) || now >= slot.expires_at) return undefined;
      const success = this.db.query<{ verified_at: number }, [string, string, string, string]>(`
        SELECT verified_at FROM tc_owner_challenge_success
        WHERE workspace_id=? AND installation_id=? AND transport_account_id=? AND challenge_id=?
      `).get(...scopeKey(binding), slot.challenge_id);
      if (!success || !isEpochMillis(success.verified_at)
        || success.verified_at < slot.issued_at || success.verified_at > now) return undefined;
      return { id: slot.challenge_id, expiresAt: slot.expires_at };
    });
  }

  private current(scope: InstallationScope): OwnerChallengeBinding | undefined {
    const [workspaceId, installationId, transportAccountId] = scopeKey(scope);
    const binding = this.readCurrentBinding(Object.freeze({ workspaceId, installationId, transportAccountId }), this.db);
    return scoped(binding) && scopeMatches(binding, scope)
      && [binding.ownerPrincipalId, binding.personalAccountId, binding.assistantAccountId].every(isTeamCoordinatorId)
      && binding.personalAccountId !== binding.assistantAccountId
      && Number.isSafeInteger(binding.bindingRevision) && binding.bindingRevision >= 0 ? binding : undefined;
  }

  private readSlot(scope: InstallationScope): ChallengeRow | null {
    return this.db.query<ChallengeRow, [string, string, string]>(`
      SELECT challenge_id, digest, owner_id, personal_account_id, assistant_account_id, binding_revision, issued_at,
        expires_at, attempts FROM tc_owner_challenge_slots
        WHERE workspace_id = ? AND installation_id = ? AND transport_account_id = ?
    `).get(...scopeKey(scope));
  }
}
