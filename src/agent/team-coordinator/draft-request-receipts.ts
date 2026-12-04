import type { Database } from 'bun:sqlite';
import { createHash, randomBytes } from 'node:crypto';
import { sqliteTransaction } from '../../domain/sqlite-values';
import { isTeamCoordinatorId } from './contracts';
import { requireCoordinatorForeignKeys } from './schema';

type Owner = Readonly<{ workspaceId: string; actorId: string }>;
type Scope = Owner & Readonly<{ projectId: string }>;
type Grant = (scope: Scope, db: Database) => boolean;
export interface DraftRequestKey { projectId: string; requestId: string; requestDigest: string }
export type DraftRequestOutcome =
  | { status: 'completed'; receiptHash: string }
  | { status: 'failed' | 'uncertain'; receiptHash: null };
type Receipt = { status: 'pending'; receiptHash: null } | DraftRequestOutcome;
export type DraftRequestReservation =
  | { took: true; fence: string; status: 'pending'; receiptHash: null }
  | (Receipt & { took: false });

interface ReceiptRow {
  request_digest: string;
  fence_digest: string;
  status: string;
  receipt_hash: string | null;
}

const migration = `
  CREATE TABLE IF NOT EXISTS tc_draft_request_receipts (
    request_id TEXT NOT NULL,
    workspace_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    owner_id TEXT NOT NULL,
    request_digest TEXT NOT NULL CHECK (length(request_digest) = 64 AND request_digest NOT GLOB '*[^0-9a-f]*'),
    fence_digest TEXT NOT NULL CHECK (length(fence_digest) = 64 AND fence_digest NOT GLOB '*[^0-9a-f]*'),
    status TEXT NOT NULL CHECK (status IN ('pending', 'completed', 'failed', 'uncertain')),
    receipt_hash TEXT,
    CHECK (
      (status = 'completed' AND receipt_hash IS NOT NULL AND length(receipt_hash) = 64
        AND receipt_hash NOT GLOB '*[^0-9a-f]*')
      OR (status <> 'completed' AND receipt_hash IS NULL)
    ),
    PRIMARY KEY (workspace_id, project_id, owner_id, request_id),
    FOREIGN KEY (workspace_id, project_id) REFERENCES tc_projects(workspace_id, project_id)
  ) STRICT;
`;

export class TeamDraftRequestConflict extends Error {
  constructor() {
    super('Draft request conflict');
    this.name = 'TeamDraftRequestConflict';
  }
}

export class TeamDraftRequestUnavailable extends Error {
  constructor() {
    super('Draft request unavailable');
    this.name = 'TeamDraftRequestUnavailable';
  }
}

const validDigest = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const hashFence = (fence: string): string => createHash('sha256').update(fence).digest('hex');

function checkKey(request: DraftRequestKey): void {
  if (!isTeamCoordinatorId(request.requestId) || !isTeamCoordinatorId(request.projectId) || !validDigest(request.requestDigest)) {
    throw new TypeError('Invalid draft request key');
  }
}

function terminal(status: unknown, receiptHash: unknown): DraftRequestOutcome | undefined {
  if (status === 'completed' && validDigest(receiptHash)) return { status, receiptHash };
  if ((status === 'failed' || status === 'uncertain') && receiptHash === null) return { status, receiptHash: null };
  return undefined;
}

function persistedReceipt(row: ReceiptRow): Receipt {
  if (row.status === 'pending' && row.receipt_hash === null) return { status: 'pending', receiptHash: null };
  const outcome = terminal(row.status, row.receipt_hash);
  if (!outcome) throw new TeamDraftRequestUnavailable();
  return outcome;
}

/**
 * A bounded server-owned receipt ledger. Its caller must first verify the dashboard owner
 * used to construct it. Receipt replay never loads a brief, draft document or planner.
 * Pending is not a renewable lease: a losing/restarted process never reacquires its fence.
 */
export class TeamDraftRequestReceipts {
  private readonly owner: Owner;

  constructor(private readonly db: Database, owner: Owner, private readonly canPlanProject: Grant) {
    if (!isTeamCoordinatorId(owner.workspaceId) || !isTeamCoordinatorId(owner.actorId)) {
      throw new TypeError('Invalid trusted draft request owner');
    }
    this.owner = Object.freeze({ workspaceId: owner.workspaceId, actorId: owner.actorId });
    requireCoordinatorForeignKeys(db);
    sqliteTransaction(db, 'immediate', () => { db.exec(migration); });
  }

  reserve(request: DraftRequestKey): DraftRequestReservation {
    checkKey(request);
    return this.withProject(request.projectId, (scope) => {
      const row = this.find(scope, request.requestId);
      if (row) {
        if (row.request_digest !== request.requestDigest) throw new TeamDraftRequestConflict();
        return { ...persistedReceipt(row), took: false };
      }
      const fence = randomBytes(32).toString('hex');
      this.db.query(`
        INSERT INTO tc_draft_request_receipts
          (request_id, workspace_id, project_id, owner_id, request_digest, fence_digest, status, receipt_hash)
        VALUES (?, ?, ?, ?, ?, ?, 'pending', NULL)
      `).run(request.requestId, scope.workspaceId, scope.projectId, scope.actorId, request.requestDigest, hashFence(fence));
      return { took: true, fence, status: 'pending', receiptHash: null };
    });
  }

  finish(request: DraftRequestKey, fence: string, outcome: DraftRequestOutcome): DraftRequestOutcome {
    checkKey(request);
    const requested = terminal(outcome.status, outcome.receiptHash);
    if (!validDigest(fence) || !requested) throw new TypeError('Invalid draft request finish');
    const fenceDigest = hashFence(fence);

    return this.withProject(request.projectId, (scope) => {
      const row = this.find(scope, request.requestId);
      if (!row || row.request_digest !== request.requestDigest || row.fence_digest !== fenceDigest) {
        throw new TeamDraftRequestConflict();
      }
      const previous = persistedReceipt(row);
      if (previous.status !== 'pending') {
        if (previous.status === requested.status && previous.receiptHash === requested.receiptHash) return previous;
        throw new TeamDraftRequestConflict();
      }
      const update = this.db.query(`
        UPDATE tc_draft_request_receipts SET status=?, receipt_hash=?
        WHERE request_id=? AND workspace_id=? AND project_id=? AND owner_id=?
          AND request_digest=? AND fence_digest=? AND status='pending'
      `).run(requested.status, requested.receiptHash, request.requestId, scope.workspaceId, scope.projectId,
        scope.actorId, request.requestDigest, fenceDigest);
      if (update.changes !== 1) throw new TeamDraftRequestConflict();
      return requested;
    });
  }

  private withProject<T>(projectId: string, work: (scope: Scope) => T): T {
    // A nested savepoint can release a fence/receipt before its outer transaction commits.
    if (this.db.inTransaction) throw new TeamDraftRequestUnavailable();
    requireCoordinatorForeignKeys(this.db);
    return sqliteTransaction(this.db, 'immediate', () => {
      const scope = Object.freeze({ ...this.owner, projectId });
      if (!Object.is(this.canPlanProject(scope, this.db), true)
        || this.db.query('SELECT 1 FROM tc_projects WHERE workspace_id=? AND project_id=?')
          .get(scope.workspaceId, scope.projectId) === null) throw new TeamDraftRequestUnavailable();
      return work(scope);
    });
  }

  private find(scope: Scope, id: string): ReceiptRow | null {
    return this.db.query<ReceiptRow, [string, string, string, string]>(`
      SELECT request_digest, fence_digest, status, receipt_hash FROM tc_draft_request_receipts
      WHERE workspace_id=? AND project_id=? AND owner_id=? AND request_id=?
    `).get(scope.workspaceId, scope.projectId, scope.actorId, id);
  }
}
