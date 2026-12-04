import type { ExecutiveIngressKind, ExecutiveOrigin } from './contracts';
import type { ExecutiveRoomBindingStore } from './room-binding';

export interface ExecutiveIngressClassification {
  ingressKind: ExecutiveIngressKind;
  origin: ExecutiveOrigin;
  customerFallbackAllowed: boolean;
  manualTakeoverDetected: boolean;
  reasonCode: string;
}

export function classifyExecutiveIngress(input: {
  store: ExecutiveRoomBindingStore;
  knownAgentMessageIds: ReadonlySet<string>;
  workspaceId: string;
  chatId: string;
  participantJid: string | null;
  providerMessageId: string;
  fromMe: boolean;
  historical: boolean;
  observedAt: number;
}): ExecutiveIngressClassification {
  const binding = input.store.getBinding(input.workspaceId, input.chatId);
  if (!binding) {
    return {
      ingressKind: 'customer',
      origin: 'unverified',
      customerFallbackAllowed: true,
      manualTakeoverDetected: false,
      reasonCode: 'not_command_room',
    };
  }

  if (input.historical || !input.providerMessageId.trim() || !input.participantJid) {
    return {
      ingressKind: 'quarantine',
      origin: 'unverified',
      customerFallbackAllowed: false,
      manualTakeoverDetected: false,
      reasonCode: input.historical ? 'historical_replay_denied' : 'missing_provenance',
    };
  }

  if (binding.status !== 'verified') {
    return {
      ingressKind: 'quarantine',
      origin: 'unverified',
      customerFallbackAllowed: false,
      manualTakeoverDetected: false,
      reasonCode: `room_${binding.status}`,
    };
  }

  if (input.fromMe || input.participantJid === binding.assistantCanonicalJid) {
    if (input.knownAgentMessageIds.has(input.providerMessageId)) {
      return {
        ingressKind: 'ignore',
        origin: 'agent_echo',
        customerFallbackAllowed: false,
        manualTakeoverDetected: false,
        reasonCode: 'agent_echo_matched',
      };
    }
    return {
      ingressKind: 'ignore',
      origin: 'manual_or_unknown',
      customerFallbackAllowed: false,
      manualTakeoverDetected: true,
      reasonCode: 'manual_outbound_detected',
    };
  }

  if (input.participantJid === binding.ownerCanonicalJid) {
    return {
      ingressKind: 'command_room',
      origin: 'verified_owner',
      customerFallbackAllowed: false,
      manualTakeoverDetected: false,
      reasonCode: 'verified_owner_command',
    };
  }

  return {
    ingressKind: 'quarantine',
    origin: 'unverified',
    customerFallbackAllowed: false,
    manualTakeoverDetected: false,
    reasonCode: 'unknown_participant',
  };
}
