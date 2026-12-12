import type { Database } from 'bun:sqlite';
import type { RoomBindingRecord } from './contracts';
import { runMigrations } from '../../../persistence/sqlite/migrations';

const TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS tc_executive_rooms (
    workspace_id TEXT NOT NULL,
    room_id TEXT NOT NULL,
    owner_principal_id TEXT NOT NULL,
    owner_canonical_jid TEXT NOT NULL,
    assistant_account_id TEXT NOT NULL,
    assistant_canonical_jid TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('verified', 'suspended', 'revoked')),
    binding_revision INTEGER NOT NULL CHECK (binding_revision >= 1),
    membership_epoch INTEGER NOT NULL CHECK (membership_epoch >= 1),
    reason TEXT,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (workspace_id, room_id)
  ) STRICT;
`;

function exactTwoMembers(memberJids: readonly string[], ownerJid: string, assistantJid: string): boolean {
  if (memberJids.length !== 2) return false;
  const set = new Set(memberJids);
  return set.size === 2 && set.has(ownerJid) && set.has(assistantJid) && ownerJid !== assistantJid;
}

export class ExecutiveRoomBindingStore {
  private readonly db: Database;
  private readonly now: () => number;

  constructor(db: Database, options?: { now?: () => number }) {
    this.db = db;
    this.now = options?.now ?? (() => Date.now());
    runMigrations(db, 'team_coordinator.rooms', [{ version: 1, name: 'baseline', up: () => { this.db.run(TABLE_SQL); } }]);
  }

  bindRoom(input: {
    workspaceId: string;
    roomId: string;
    ownerPrincipalId: string;
    ownerCanonicalJid: string;
    assistantAccountId: string;
    assistantCanonicalJid: string;
    ownerProofVerified: boolean;
    memberJids: readonly string[];
  }): RoomBindingRecord {
    if (!input.ownerProofVerified) {
      throw new Error('owner_proof_required');
    }
    if (!exactTwoMembers(input.memberJids, input.ownerCanonicalJid, input.assistantCanonicalJid)) {
      throw new Error('exact_two_member_room_required');
    }
    const existing = this.getBinding(input.workspaceId, input.roomId);
    const bindingRevision = (existing?.bindingRevision ?? 0) + 1;
    const membershipEpoch = (existing?.membershipEpoch ?? 0) + 1;
    const updatedAt = this.now();

    this.db
      .prepare(
        `INSERT INTO tc_executive_rooms (
           workspace_id, room_id, owner_principal_id, owner_canonical_jid,
           assistant_account_id, assistant_canonical_jid, status,
           binding_revision, membership_epoch, reason, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, 'verified', ?, ?, NULL, ?)
         ON CONFLICT (workspace_id, room_id) DO UPDATE SET
           owner_principal_id = excluded.owner_principal_id,
           owner_canonical_jid = excluded.owner_canonical_jid,
           assistant_account_id = excluded.assistant_account_id,
           assistant_canonical_jid = excluded.assistant_canonical_jid,
           status = 'verified',
           binding_revision = excluded.binding_revision,
           membership_epoch = excluded.membership_epoch,
           reason = NULL,
           updated_at = excluded.updated_at`,
      )
      .run(
        input.workspaceId,
        input.roomId,
        input.ownerPrincipalId,
        input.ownerCanonicalJid,
        input.assistantAccountId,
        input.assistantCanonicalJid,
        bindingRevision,
        membershipEpoch,
        updatedAt,
      );

    return {
      workspaceId: input.workspaceId,
      roomId: input.roomId,
      ownerPrincipalId: input.ownerPrincipalId,
      ownerCanonicalJid: input.ownerCanonicalJid,
      assistantAccountId: input.assistantAccountId,
      assistantCanonicalJid: input.assistantCanonicalJid,
      status: 'verified',
      bindingRevision,
      membershipEpoch,
      updatedAt,
    };
  }

  verifyRoom(input: { workspaceId: string; roomId: string; memberJids: readonly string[] }): RoomBindingRecord {
    const existing = this.getBinding(input.workspaceId, input.roomId);
    if (!existing) {
      throw new Error('room_not_bound');
    }
    if (existing.status === 'revoked') {
      return existing;
    }
    if (!exactTwoMembers(input.memberJids, existing.ownerCanonicalJid, existing.assistantCanonicalJid)) {
      const updatedAt = this.now();
      const nextEpoch = existing.membershipEpoch + 1;
      this.db
        .prepare(
          `UPDATE tc_executive_rooms
           SET status = 'suspended', membership_epoch = ?, reason = 'membership_mismatch', updated_at = ?
           WHERE workspace_id = ? AND room_id = ?`,
        )
        .run(nextEpoch, updatedAt, input.workspaceId, input.roomId);
      return { ...existing, status: 'suspended', membershipEpoch: nextEpoch, reason: 'membership_mismatch', updatedAt };
    }
    return existing;
  }

  revokeRoom(input: { workspaceId: string; roomId: string; actorId: string; reason: string }): void {
    const updatedAt = this.now();
    this.db
      .prepare(
        `UPDATE tc_executive_rooms
         SET status = 'revoked', reason = ?, updated_at = ?
         WHERE workspace_id = ? AND room_id = ?`,
      )
      .run(input.reason, updatedAt, input.workspaceId, input.roomId);
  }

  getBinding(workspaceId: string, roomId: string): RoomBindingRecord | undefined {
    const row = this.db
      .query<
        {
          workspace_id: string;
          room_id: string;
          owner_principal_id: string;
          owner_canonical_jid: string;
          assistant_account_id: string;
          assistant_canonical_jid: string;
          status: 'verified' | 'suspended' | 'revoked';
          binding_revision: number;
          membership_epoch: number;
          reason: string | null;
          updated_at: number;
        },
        [string, string]
      >(
        `SELECT workspace_id, room_id, owner_principal_id, owner_canonical_jid,
                assistant_account_id, assistant_canonical_jid, status,
                binding_revision, membership_epoch, reason, updated_at
         FROM tc_executive_rooms
         WHERE workspace_id = ? AND room_id = ?`,
      )
      .get(workspaceId, roomId);
    if (!row) return undefined;
    return {
      workspaceId: row.workspace_id,
      roomId: row.room_id,
      ownerPrincipalId: row.owner_principal_id,
      ownerCanonicalJid: row.owner_canonical_jid,
      assistantAccountId: row.assistant_account_id,
      assistantCanonicalJid: row.assistant_canonical_jid,
      status: row.status,
      bindingRevision: row.binding_revision,
      membershipEpoch: row.membership_epoch,
      reason: row.reason ?? undefined,
      updatedAt: row.updated_at,
    };
  }
}
