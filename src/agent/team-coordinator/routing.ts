import type { Database } from 'bun:sqlite';
import { InboundJobLedger, type InboundJob } from '../../domain/inbound-job-ledger';
import { sqliteTransaction } from '../../domain/sqlite-values';
import type { ContactIdentity, ContactIdentityDirectory } from '../../identity/contact-directory';
import { isEpochMillis, parseTask, type TaskScope } from './contracts';
import type { TeamPolicyStore } from './policy-store';
import { requireCoordinatorForeignKeys } from './schema';
import { runMigrations } from '../../persistence/sqlite/migrations';

/** Constructed only by an authenticated transport adapter, never from message text. */
export interface ClaimedTeamDelivery {
  jobId: string;
  claimOwner: string;
  attempt: number;
  providerMessageId: string;
  transportAccountId: string;
  chatId: string;
  participantId: string;
  historical: boolean | undefined;
}

type TeamSelection = TaskScope & {
  kind: 'team'; taskId: string; memberId: string; taskRevision: number; enrollmentRevision: number;
};
type ReceiptKey = [string, string, string, string];
interface RouteReceipt { job_id: string; result_json: string; last_attempt: number }
type InternalRoute = TeamSelection | { kind: 'unresolved' };
export type TeamInboundRoute = InternalRoute | { kind: 'ignored' | 'customer' | 'duplicate' };

const MAX_ENROLLMENTS = 100;

function matchesCurrentClaim(job: InboundJob | undefined, delivery: ClaimedTeamDelivery, now: number): job is InboundJob {
  return job !== undefined && job.state === 'claimed' && job.leaseOwner === delivery.claimOwner
    && job.attemptCount === delivery.attempt && isEpochMillis(job.leaseExpiresAt) && job.leaseExpiresAt > now
    && job.chatId === delivery.chatId && job.payload.sender === delivery.participantId
    && isEpochMillis(job.payload.timestamp) && job.payload.timestamp <= now
    && delivery.historical === false && !job.payload.isFromMe
    && typeof delivery.providerMessageId === 'string' && delivery.providerMessageId.length > 0
    && delivery.providerMessageId.length <= 512 && job.payload.nativeMessageId === delivery.providerMessageId;
}

/**
 * Durable, no-effect classification on the existing inbound claim. This does
 * not complete a claim, mutate a task, invoke a model, or authorize an effect.
 */
export class TeamInboundRouter {
  private readonly ledger: InboundJobLedger;

  constructor(private readonly db: Database, private readonly store: TeamPolicyStore,
    private readonly directory: ContactIdentityDirectory) {
    requireCoordinatorForeignKeys(db);
    this.ledger = new InboundJobLedger(db);
    runMigrations(db, 'team_coordinator.routing', [{ version: 1, name: 'baseline', up: () => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS tc_inbound_route_receipts (
          workspace_id TEXT NOT NULL, account_id TEXT NOT NULL, chat_id TEXT NOT NULL, provider_id TEXT NOT NULL,
          job_id TEXT NOT NULL, result_json TEXT NOT NULL, recorded_at INTEGER NOT NULL,
          last_attempt INTEGER NOT NULL CHECK (last_attempt >= 1),
          PRIMARY KEY (workspace_id, account_id, chat_id, provider_id),
          FOREIGN KEY (job_id) REFERENCES inbound_jobs(id)
        ) STRICT
      `);
    } }]);
  }

  consume(delivery: ClaimedTeamDelivery, now: number): TeamInboundRoute {
    const authority = this.store.authority;
    if (!isEpochMillis(now) || delivery.transportAccountId !== authority.transportAccountId
      || delivery.chatId !== delivery.participantId) return { kind: 'ignored' };
    return sqliteTransaction(this.db, 'immediate', () => {
      const job = this.ledger.getJob(delivery.jobId);
      if (!matchesCurrentClaim(job, delivery, now)) return { kind: 'ignored' };

      const key: ReceiptKey = [authority.workspaceId, authority.transportAccountId, delivery.chatId, delivery.providerMessageId];
      const previous = this.db.query<RouteReceipt, ReceiptKey>(`
        SELECT job_id, result_json, last_attempt FROM tc_inbound_route_receipts
        WHERE workspace_id = ? AND account_id = ? AND chat_id = ? AND provider_id = ?
      `).get(...key);
      if (previous) return this.reclaim(key, previous, job);

      const route = this.resolve(job);
      if (route.kind !== 'team' && route.kind !== 'unresolved') return route;
      this.db.query(`
        INSERT INTO tc_inbound_route_receipts
          (workspace_id, account_id, chat_id, provider_id, job_id, result_json, recorded_at, last_attempt)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(...key, job.id, JSON.stringify(route), now, job.attemptCount);
      return route;
    });
  }

  private reclaim(key: ReceiptKey, receipt: RouteReceipt, job: InboundJob): TeamInboundRoute {
    // A changed ledger job is not the original persisted delivery, even if
    // the provider identifier matches. Same-attempt calls never re-dispatch.
    if (receipt.job_id !== job.id || receipt.last_attempt >= job.attemptCount) return { kind: 'duplicate' };
    const current = this.resolve(job);
    this.db.query(`
      UPDATE tc_inbound_route_receipts SET last_attempt = ?
      WHERE workspace_id = ? AND account_id = ? AND chat_id = ? AND provider_id = ?
    `).run(job.attemptCount, ...key);
    // Only the identical, still-eligible historical route may be re-exposed.
    // A former team receipt must never fall through to the customer handler.
    return current.kind === 'team' && JSON.stringify(current) === receipt.result_json
      ? current : { kind: 'unresolved' };
  }

  /** Known/revoked enrollment is sufficient for isolation, never authority. */
  knowsParticipant(jid: string): boolean {
    const { brandId } = this.store.authority;
    const identity = this.directory.resolve({ brandId, jid });
    return identity?.kind !== 'group' && this.enrollments(jid, identity).length > 0;
  }

  private enrollments(jid: string, identity: ContactIdentity | undefined) {
    const { workspaceId, transportAccountId } = this.store.authority;
    return this.db.query<{ project_id: string; member_id: string }, [string, string, string, string, string, number]>(`
      SELECT DISTINCT project_id, member_id FROM tc_enrollments WHERE workspace_id = ? AND account_id = ?
      AND (contact_id IN (?, ?) OR json_extract(record_json, '$.binding.jid') = ?)
      LIMIT ?
    `).all(workspaceId, transportAccountId, identity?.contactId ?? '', identity?.rawContactId ?? '', jid, MAX_ENROLLMENTS + 1);
  }

  private resolve(job: InboundJob): TeamInboundRoute {
    const { workspaceId, brandId, transportAccountId } = this.store.authority;
    const jid = job.chatId;
    const identity = this.directory.resolve({ brandId, jid });
    if (identity && identity.kind !== 'direct') return { kind: 'ignored' };

    const related = this.enrollments(jid, identity);
    if (!related.length) return { kind: job.provenance?.shadow ? 'unresolved' : 'customer' };
    const shadowReplyContext = job.provenance?.shadow?.replyContext;
    if (!identity?.verified || related.length > MAX_ENROLLMENTS || job.payload.replyToId
      || (shadowReplyContext && shadowReplyContext !== 'standalone')) {
      // Explicit reply correlation needs a persisted outbound-to-episode binding.
      // Until it exists, never guess that a quoted reply refers to today's task.
      return { kind: 'unresolved' };
    }

    let selected: TeamSelection | undefined;
    for (const { project_id: projectId, member_id: memberId } of related) {
      const enrollment = this.store.readEnrollment({ workspaceId, projectId }, memberId);
      if (!enrollment?.active || enrollment.transportAccountId !== transportAccountId
        || job.payload.timestamp < enrollment.verifiedAt || enrollment.binding.contactId !== identity.contactId
        || enrollment.binding.jid !== jid || enrollment.binding.brandId !== brandId
        || enrollment.binding.aliasId !== identity.aliasId || enrollment.binding.rawContactId !== identity.rawContactId
        || enrollment.binding.identityVersion !== identity.version) continue;
      const tasks = this.db.query<{ task_json: string }, [string, string, string]>(`
        SELECT task_json FROM tc_tasks WHERE workspace_id = ? AND project_id = ?
        AND state IN ('assigned','in_progress','submitted') AND json_extract(task_json, '$.assigneeId') = ?
        LIMIT 2
      `).all(workspaceId, projectId, memberId);
      for (const { task_json } of tasks) {
        if (selected) return { kind: 'unresolved' };
        const task = parseTask(JSON.parse(task_json) as unknown);
        selected = { kind: 'team', workspaceId, projectId, objectiveId: task.objectiveId, taskId: task.id,
          memberId, taskRevision: task.revision, enrollmentRevision: enrollment.revision };
      }
    }
    return selected ?? { kind: 'unresolved' };
  }
}
