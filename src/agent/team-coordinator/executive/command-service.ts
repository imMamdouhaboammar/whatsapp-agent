import type { ExecutiveIntent } from './contracts';
import { parseExecutiveCommand } from './command-parser';

export interface ExecutiveCommandExecutionResult {
  executed: boolean;
  intent: ExecutiveIntent;
  reasonCode: string;
}

export function executeExecutiveCommand(input: {
  text: string;
  zone: string;
  observedAt: number;
  pendingApprovalCount: number;
  roomVerified: boolean;
  explicitDecisionId?: string;
}): ExecutiveCommandExecutionResult {
  if (!input.roomVerified) {
    return { executed: false, intent: 'clarify', reasonCode: 'room_not_verified' };
  }

  const parsed = parseExecutiveCommand({
    text: input.text,
    zone: input.zone,
    observedAt: input.observedAt,
  });
  const primary = parsed.commands[0];
  if (!primary) {
    return { executed: false, intent: 'clarify', reasonCode: 'empty_command' };
  }

  if (primary.intent === 'approve' && !input.explicitDecisionId && input.pendingApprovalCount > 1) {
    return {
      executed: false,
      intent: 'approve',
      reasonCode: 'ambiguous_approval_requires_id',
    };
  }

  if (primary.intent === 'pause' || primary.intent === 'query' || primary.intent === 'memory_query') {
    return {
      executed: true,
      intent: primary.intent,
      reasonCode: 'executed_safe_command',
    };
  }

  return {
    executed: false,
    intent: primary.intent,
    reasonCode: primary.requiresConfirmation ? 'draft_confirmation_required' : 'clarification_required',
  };
}
