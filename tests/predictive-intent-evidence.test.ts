import { describe, expect, it } from 'bun:test';
import { computePredictiveScore } from '../src/sales/predictive-scorer';
import type { ChatMessage } from '../src/domain/types';

const NOW = 1_700_000_000_000;
const CHAT_ID = 'customer@s.whatsapp.net';

function scoreOne(text: string, hoursAgo = 1) {
  const timestamp = NOW - hoursAgo * 3_600_000;
  const messages: ChatMessage[] = [
    { id: 'agent', chatId: CHAT_ID, sender: 'owner', text: 'أهلا بيك', timestamp: timestamp - 60_000, isFromMe: true, type: 'text' },
    { id: 'customer', chatId: CHAT_ID, sender: CHAT_ID, text, timestamp, isFromMe: false, type: 'text' }
  ];
  return computePredictiveScore({
    chat: { id: CHAT_ID, name: 'عميل', unreadCount: 1, isGroup: false, agentMode: 'copilot', lastTimestamp: timestamp },
    messages,
    now: NOW
  });
}

describe('predictive scorer: signed evidence from the #293 reproduction cases', () => {
  it('does not add churn risk to a buyer asking about warranty and returns', () => {
    const score = scoreOne('المنتج ده عليه ضمان؟ ولو معجبنيش فيه استرجاع؟');

    expect(score.churnRisk).toBeLessThanOrEqual(0.1);
    expect(score.factors).not.toContain('objection_trust_concern');
    expect(score.factors).toContain('active_evaluation');
  });

  it('reads an Egyptian polite withdrawal as churn evidence', () => {
    const score = scoreOne('تمام براحتكم خالص');

    expect(score.churnRisk).toBeGreaterThan(0.1);
    expect(score.factors).toContain('hesitation_or_ghosting');
    expect(score.evidence?.some((entry) => entry.label === 'churn' && entry.sign === 1)).toBe(true);
  });

  it('reads a Gulf deferral as churn evidence', () => {
    const score = scoreOne('يعطيك العافية، بشوف وأرد لك');

    expect(score.churnRisk).toBeGreaterThan(0.1);
    expect(score.factors).toContain('hesitation_or_ghosting');
    expect(score.evidence?.find((entry) => entry.label === 'churn')?.dialect).toBe('gulf');
  });

  it('keeps an angry customer who is ordering as a hot lead', () => {
    const score = scoreOne('انتو اتأخرتوا جدا في الرد! بكام الشحن لمدينة نصر؟ عايز اطلب النهارده');

    expect(score.classification).toBe('hot_lead');
    expect(score.factors).toContain('ready_to_buy_signal');
    expect(score.factors).toContain('frustration_detected');
  });

  it('turns a negated purchase phrase into withdrawal evidence', () => {
    const score = scoreOne('لا خلاص مش عايز اطلب');

    expect(score.factors).not.toContain('ready_to_buy_signal');
    expect(score.churnRisk).toBeGreaterThan(score.buyProbability);
  });

  it('counts a warranty complaint as a concern, not as evaluation', () => {
    const score = scoreOne('انتو نصابين والضمان ده كلام فاضي');

    expect(score.factors).not.toContain('active_evaluation');
    expect(score.churnRisk).toBeGreaterThan(0.5);
  });

  it('does not wait on a follow-up for a customer who only said goodbye', () => {
    const score = scoreOne('maybe later, thanks');

    expect(score.factors).not.toContain('awaiting_followup');
    expect(score.buyProbability).toBeLessThanOrEqual(0.15);
  });
});
