import type { MemoryKind } from './contracts';

export function evaluateMemoryPromotion(input: {
  actorKind: 'owner' | 'participant' | 'model';
  kind: MemoryKind;
  hasOwnerApproval: boolean;
  hasSourceEvents: boolean;
}): { allowed: boolean; reasonCode: string } {
  if (!input.hasSourceEvents) {
    return { allowed: false, reasonCode: 'missing_source_attribution' };
  }
  if (input.actorKind === 'participant' && (input.kind === 'owner_rule' || input.kind === 'role')) {
    return { allowed: false, reasonCode: 'participant_cannot_promote_owner_rule' };
  }
  if ((input.kind === 'owner_rule' || input.kind === 'role' || input.kind === 'tactic') && !input.hasOwnerApproval) {
    return { allowed: false, reasonCode: 'owner_approval_required' };
  }
  return { allowed: true, reasonCode: 'promotion_allowed' };
}
