import type { AutomationActionDto, ContactStage } from '../api/crm';

export type ActionType = 'send_text' | 'add_tag' | 'set_stage';

export const STAGES: ContactStage[] = ['lead', 'qualified', 'negotiation', 'customer', 'vip', 'archived'];

export function buildAutomationAction(type: ActionType, input: string): AutomationActionDto | null {
  const value = input.trim();
  if (!value) return null;
  if (type === 'send_text') return { type, text: value };
  if (type === 'add_tag') return { type, tagName: value };
  const stage = STAGES.find(item => item === value);
  return stage ? { type, stage } : null;
}
