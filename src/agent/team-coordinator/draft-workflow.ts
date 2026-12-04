import type { Database } from 'bun:sqlite';
import { isTeamCoordinatorId } from './contracts';
import {
  TeamDraftRequestConflict, TeamDraftRequestReceipts, TeamDraftRequestUnavailable,
  type DraftReviewArtifact,
} from './draft-request-receipts';
import type { ObjectiveDraftPlanner, PreparedDraftReviewContext, TrustedObjectiveDraftContext } from './planner';

type Owner = Readonly<{ workspaceId: string; actorId: string }>;
type OwnerProject = Owner & Readonly<{ projectId: string }>;
type CheckCurrent = (scope: OwnerProject, prepared: PreparedDraftReviewContext, db: Database) => boolean;

export type DraftWorkflowResult =
  | { status: 'completed'; artifact: DraftReviewArtifact }
  | { status: 'pending' | 'failed' | 'uncertain' };

function receiptOperation<T>(operation: () => T): T {
  try {
    return operation();
  } catch (error) {
    if (error instanceof TeamDraftRequestConflict || error instanceof TeamDraftRequestUnavailable) throw error;
    throw new TeamDraftRequestUnavailable();
  }
}

/**
 * Host-only composition. The host authenticates the configured owner and supplies project
 * facts, and checks that they remain current in the provided SQLite snapshot.
 * This produces an unconfirmed review, never an approval or an activation.
 */
export class TeamDraftWorkflow {
  private readonly owner: Owner;

  constructor(private readonly db: Database, owner: Owner, private readonly planner: ObjectiveDraftPlanner,
    private readonly checkCurrent: CheckCurrent) {
    if (!isTeamCoordinatorId(owner.workspaceId) || !isTeamCoordinatorId(owner.actorId)) {
      throw new TypeError('Invalid configured draft owner');
    }
    this.owner = Object.freeze({ workspaceId: owner.workspaceId, actorId: owner.actorId });
  }

  async propose(context: TrustedObjectiveDraftContext, requestId: string, request: unknown): Promise<DraftWorkflowResult> {
    if (!isTeamCoordinatorId(requestId)) throw new TypeError('Invalid draft request ID');
    const prepared = this.planner.prepareObjective(context, request);
    const facts = prepared.reviewContext;
    if (facts.principal.id !== this.owner.actorId || facts.principal.workspaceId !== this.owner.workspaceId
      || this.db.inTransaction) throw new TeamDraftRequestUnavailable();

    // Own the callback for this exact preparation. Concurrent requests never replace its facts.
    const receipts = receiptOperation(() => new TeamDraftRequestReceipts(this.db, this.owner,
      (scope, transaction) => this.checkCurrent(scope, facts, transaction)));
    const key = { requestId, projectId: facts.project.id, requestDigest: prepared.requestDigest };
    const reservation = receiptOperation(() => receipts.reserve(key));
    if (!reservation.took) {
      if (reservation.status !== 'completed') return { status: reservation.status };
      const artifact = receiptOperation(() => receipts.readDraftReview(key, facts));
      if (!artifact) throw new TeamDraftRequestUnavailable();
      return { status: 'completed', artifact };
    }

    const finish = (status: 'failed' | 'uncertain'): DraftWorkflowResult => {
      receiptOperation(() => receipts.finish(key, reservation.fence, { status, receiptHash: null }));
      return { status };
    };
    let proposal: Awaited<ReturnType<ObjectiveDraftPlanner['proposePreparedObjective']>>;
    try {
      proposal = await this.planner.proposePreparedObjective(prepared);
    } catch {
      return finish('uncertain');
    }
    if (proposal.status === 'deferred') {
      return finish(proposal.reason === 'model_unavailable' ? 'uncertain' : 'failed');
    }
    const artifact = receiptOperation(() =>
      receipts.completeWithDraftReview(key, reservation.fence, facts, proposal.draft));
    return { status: 'completed', artifact };
  }
}
