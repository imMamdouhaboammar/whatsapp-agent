import type { MemoryStore } from '../domain/memory-store';
import type { ContactDossier } from '../domain/types';
import { evaluateAutomations, interpolateTemplate } from './automation-engine';
import type { CrmStore } from './crm-store';

export interface RunInboundAutomationsParams {
  crmStore: CrmStore;
  memoryStore: MemoryStore;
  chatId: string;
  text: string;
  isNewContact?: boolean;
  sendText?: (chatId: string, text: string) => Promise<unknown>;
}

export interface InboundAutomationExecutionResult {
  matchedRuleIds: string[];
  appliedTags: string[];
  updatedStage?: ContactDossier['stage'];
  sentReplies: string[];
}

export async function runInboundAutomations(
  params: RunInboundAutomationsParams,
): Promise<InboundAutomationExecutionResult> {
  const { crmStore, memoryStore, chatId, text, isNewContact, sendText } = params;
  const rules = crmStore.listAutomations();
  const matches = [
    ...(isNewContact ? evaluateAutomations(rules, { event: 'new_contact' }) : []),
    ...evaluateAutomations(rules, { event: 'inbound_message', text }),
  ];

  const result: InboundAutomationExecutionResult = {
    matchedRuleIds: [],
    appliedTags: [],
    sentReplies: [],
  };
  if (matches.length === 0) return result;

  let dossier = memoryStore.getDossier(chatId);
  const seenRules = new Set<string>();

  for (const match of matches) {
    if (seenRules.has(match.ruleId)) continue;
    seenRules.add(match.ruleId);
    result.matchedRuleIds.push(match.ruleId);
    crmStore.recordAutomationRun(match.ruleId);

    for (const action of match.actions) {
      if (action.type === 'add_tag') {
        crmStore.addTagToContact(chatId, action.tagName);
        result.appliedTags.push(action.tagName);
      } else if (action.type === 'set_stage') {
        const next: ContactDossier = dossier
          ? { ...dossier, stage: action.stage, updatedAt: Date.now() }
          : {
              chatId,
              name: chatId.split('@')[0] || chatId,
              stage: action.stage,
              facts: [],
              commitments: [],
              updatedAt: Date.now(),
            };
        memoryStore.saveDossier(next);
        dossier = next;
        result.updatedStage = action.stage;
      } else if (action.type === 'set_agent_mode') {
        memoryStore.setChatMode(chatId, action.mode);
      } else if (action.type === 'send_text' && sendText) {
        const rendered = interpolateTemplate(action.text, dossier);
        await sendText(chatId, rendered);
        result.sentReplies.push(rendered);
      } else if (action.type === 'send_quick_reply' && sendText) {
        const qr = crmStore.getQuickReply(action.quickReplyId);
        if (qr) {
          const rendered = interpolateTemplate(qr.contentText, dossier);
          await sendText(chatId, rendered);
          crmStore.incrementQuickReplyUsage(qr.id);
          result.sentReplies.push(rendered);
        }
      } else if (action.type === 'fire_webhook') {
        void crmStore.dispatchWebhookEvent(action.event, { chatId, ruleId: match.ruleId, text });
      }
    }

    void crmStore.dispatchWebhookEvent('automation.triggered', {
      ruleId: match.ruleId,
      ruleName: match.ruleName,
      chatId,
    });
  }

  return result;
}
