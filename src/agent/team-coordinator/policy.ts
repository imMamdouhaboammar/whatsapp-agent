import type { AgentMode } from '../../domain/types';
import type { ContactIdentityDirectory, RecipientBinding } from '../../identity/contact-directory';
import type { TransportKind } from '../../transport/capabilities';
import { isEpochMillis, isTeamCoordinatorId, type TaskScope } from './contracts';
import { isRevision, isTeamAction, isTeamMode, type TeamAction, type TeamMode, type TeamPolicyStore,
  type TeamPrincipal, type Enrollment } from './policy-store';
import type { TeamCoordinatorRepository } from './repository';

export interface TeamPolicyRequest extends TaskScope {
  taskId: string;
  expectedTaskRevision: number;
  memberId: string;
  enrollmentRevision: number;
  grantId: string;
  grantRevision: number;
  policyRevision: number;
  action: TeamAction;
  purpose: string;
  instructionIds?: readonly string[];
  expiresAt: number;
}

/** Host-owned facts. A proposal, inbound text or model result must not supply these fields. */
export interface TeamPolicyRuntime {
  now: number;
  policyRevision: number;
  projectMode: TeamMode;
  chatMode: AgentMode;
  usedActions: number;
  paused: boolean;
  risk: 'standard' | 'sensitive' | 'employment';
  delivery: {
    transport: TransportKind;
    transportAccountId: string;
    releaseApproved: boolean;
    recipientOptIn: boolean;
    humanEscalation: boolean;
    initiating: boolean;
    lastInboundAt: number | null;
    approvedTemplate: boolean;
  };
}

type Decision = { decision: 'deny' | 'shadow' | 'draft' | 'approval_required' | 'allow_internal' | 'eligible'; reason: string };

const deny = (reason: string): Decision => ({ decision: 'deny', reason });
const TEAM_WINDOW_MS = 24 * 60 * 60 * 1000;
const participantActions = new Set<TeamAction>(['record_claim', 'propose_change', 'submit_for_review']);
const outreachActions = new Set<TeamAction>(['ask', 'request_handoff', 'confirm_receipt']);

function sameBinding(expected: RecipientBinding, observed: RecipientBinding | undefined): boolean {
  return observed !== undefined && expected.brandId === observed.brandId && expected.jid === observed.jid
    && expected.aliasId === observed.aliasId && expected.rawContactId === observed.rawContactId
    && expected.contactId === observed.contactId && expected.identityVersion === observed.identityVersion;
}

function validRequest(request: TeamPolicyRequest, runtime: TeamPolicyRuntime): boolean {
  return [request.workspaceId, request.projectId, request.objectiveId, request.taskId,
    request.memberId, request.grantId].every(isTeamCoordinatorId)
    && [request.expectedTaskRevision, request.enrollmentRevision, request.grantRevision,
      request.policyRevision, runtime.policyRevision, runtime.usedActions].every(isRevision)
    && (request.instructionIds === undefined || (Array.isArray(request.instructionIds)
      && request.instructionIds.length <= 100 && request.instructionIds.every(isTeamCoordinatorId)))
    && isTeamAction(request.action) && isTeamMode(runtime.projectMode)
    && (runtime.chatMode === 'human' || runtime.chatMode === 'copilot' || runtime.chatMode === 'autopilot')
    && (runtime.risk === 'standard' || runtime.risk === 'sensitive' || runtime.risk === 'employment')
    && typeof runtime.paused === 'boolean' && isEpochMillis(runtime.now)
    && typeof runtime.delivery.releaseApproved === 'boolean' && typeof runtime.delivery.recipientOptIn === 'boolean'
    && typeof runtime.delivery.humanEscalation === 'boolean' && typeof runtime.delivery.approvedTemplate === 'boolean'
    && isEpochMillis(request.expiresAt) && runtime.now < request.expiresAt;
}

function transportEligible(delivery: TeamPolicyRuntime['delivery'], transportAccountId: string, now: number): boolean {
  if (delivery.transport !== 'meta-cloud' || delivery.transportAccountId !== transportAccountId
    || !delivery.releaseApproved || !delivery.recipientOptIn || !delivery.humanEscalation
    || typeof delivery.initiating !== 'boolean') return false;
  const last = delivery.lastInboundAt;
  const windowOpen = isEpochMillis(last) && last <= now && now - last < TEAM_WINDOW_MS;
  return delivery.approvedTemplate || (!delivery.initiating && windowOpen);
}

function transportDecision(runtime: TeamPolicyRuntime, grantMode: TeamMode, transportAccountId: string): Decision {
  if (runtime.chatMode === 'human') return deny('human_mode');
  if (runtime.projectMode === 'shadow' || grantMode === 'shadow') return { decision: 'shadow', reason: 'shadow_mode' };
  if (runtime.chatMode === 'copilot') return { decision: 'draft', reason: 'chat_draft_ceiling' };
  if (!transportEligible(runtime.delivery, transportAccountId, runtime.now)) return deny('transport_not_eligible');
  if (runtime.risk === 'sensitive') return { decision: 'approval_required', reason: 'specific_owner_approval' };
  if (runtime.projectMode === 'copilot' || grantMode === 'copilot') {
    return { decision: 'approval_required', reason: 'copilot_mode' };
  }
  return { decision: 'eligible', reason: 'granted' };
}

export class TeamPolicy {
  constructor(private readonly store: TeamPolicyStore, private readonly tasks: TeamCoordinatorRepository,
    private readonly directory: ContactIdentityDirectory) {}

  /** Advisory until the same policy is rechecked at the actual, independently gated effect boundary. */
  evaluate(actor: TeamPrincipal, request: TeamPolicyRequest, runtime: TeamPolicyRuntime): Decision {
    if (!validRequest(request, runtime) || !this.store.isTrustedPrincipal(actor)
      || actor.workspaceId !== request.workspaceId) return deny('invalid_authority_or_intent');
    if (runtime.risk === 'employment') return deny('employment_prohibited');
    const task = this.tasks.getTask(request, request.taskId);
    if (!task || task.revision !== request.expectedTaskRevision || task.assigneeId !== request.memberId
      || task.state === 'cancelled' || task.state === 'proposed') return deny('task_scope_or_revision');
    const enrollment = this.store.readEnrollment(request, request.memberId);
    if (!enrollment?.active || enrollment.revision !== request.enrollmentRevision
      || enrollment.transportAccountId !== this.store.authority.transportAccountId
      || !this.liveBinding(enrollment.binding)) return deny('enrollment_or_binding');

    if (actor.role === 'participant') {
      return actor.actorId === request.memberId && sameBinding(enrollment.binding, actor.binding)
        && participantActions.has(request.action) && runtime.risk === 'standard' ? { decision: 'allow_internal', reason: 'participant_scope' } : deny('participant_scope');
    }

    if (task.state === 'completed' && outreachActions.has(request.action)) return deny('task_terminal');
    return this.evaluateAgent(request, runtime, enrollment);
  }

  private evaluateAgent(
    request: TeamPolicyRequest, runtime: TeamPolicyRuntime, enrollment: Enrollment,
  ): Decision {
    const grant = this.store.readGrant(request, request.grantId);
    if (!grant || grant.ownerId !== this.store.authority.ownerId || grant.revokedAt !== null
      || grant.revision !== request.grantRevision || grant.policyRevision !== request.policyRevision
      || request.policyRevision !== runtime.policyRevision || grant.purpose !== request.purpose
      || !(request.instructionIds ?? []).every(instructionId => grant.approvedInstructionIds.includes(instructionId))
      || !grant.memberConsent.some(entry => entry.memberId === request.memberId
        && entry.generation === enrollment.consentGeneration && entry.contactId === enrollment.binding.contactId)
      || !grant.actions.includes(request.action)
      || runtime.now < grant.startsAt || runtime.now >= grant.endsAt || runtime.usedActions >= grant.maxActions) {
      return deny('grant_scope_revision_or_window');
    }
    if (runtime.paused || runtime.projectMode === 'paused' || grant.mode === 'paused') return deny('paused');
    if (outreachActions.has(request.action)) {
      if (runtime.delivery.transport === 'meta-cloud' && !enrollment.binding.jid.endsWith('@s.whatsapp.net')) {
        return deny('transport_recipient_not_direct_phone');
      }
      return transportDecision(runtime, grant.mode, enrollment.transportAccountId);
    }
    if (runtime.risk === 'sensitive' || request.action === 'propose_change') {
      return { decision: 'approval_required', reason: 'specific_owner_approval' };
    }
    return { decision: 'allow_internal', reason: 'granted' };
  }

  private liveBinding(binding: RecipientBinding): boolean {
    try {
      if (binding.brandId !== this.store.authority.brandId) return false;
      const jid = this.directory.revalidateRecipient(binding);
      const identity = this.directory.resolve({ brandId: binding.brandId, jid });
      return identity?.kind === 'direct' && identity.verified
        && identity.aliasId === binding.aliasId && identity.version === binding.identityVersion;
    } catch {
      return false;
    }
  }
}
