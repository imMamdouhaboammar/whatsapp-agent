export type ExecutiveOrigin =
  | 'verified_owner'
  | 'verified_member'
  | 'agent_echo'
  | 'manual_or_unknown'
  | 'unverified';

export type ExecutiveIngressKind =
  | 'command_room'
  | 'team_dm'
  | 'customer'
  | 'ignore'
  | 'quarantine';

export type ExecutiveIntent =
  | 'query'
  | 'delegate'
  | 'teach'
  | 'correct'
  | 'feedback'
  | 'approve'
  | 'reject'
  | 'pause'
  | 'resume'
  | 'cancel'
  | 'memory_query'
  | 'forget'
  | 'schedule'
  | 'clarify';

export interface RoomBindingRecord {
  workspaceId: string;
  roomId: string;
  ownerPrincipalId: string;
  ownerCanonicalJid: string;
  assistantAccountId: string;
  assistantCanonicalJid: string;
  status: 'verified' | 'suspended' | 'revoked';
  bindingRevision: number;
  membershipEpoch: number;
  reason?: string;
  updatedAt: number;
}
