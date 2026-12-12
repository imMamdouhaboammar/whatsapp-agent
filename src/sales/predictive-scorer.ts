import type { Database } from 'bun:sqlite';
import { analyzeSalesSignals } from './signal-detector';
import type { ChatMessage, ChatSummary, ContactDossier } from '../domain/types';
import { isRecord } from '../domain/sqlite-values';
import { runMigrations } from '../persistence/sqlite/migrations';

function parseJsonSafe(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

export type PredictiveClassification = 'hot_lead' | 'churn_risk' | 'warm' | 'neutral';

export interface PredictiveChatScore {
  brandId: string;
  chatId: string;
  chatName: string;
  buyProbability: number;
  churnRisk: number;
  classification: PredictiveClassification;
  factors: string[];
  suggestedFollowUp?: string;
  lastMessageAt: number;
  computedAt: number;
}

const FRUSTRATION_PATTERN =
  /(?:مفيش\s*رد|فين\s*الرد|تأخير|مشكلة|سيء|زعلان|مش\s*هتعامل|خلاص\s*مش\s*عايز|الغاء|إلغاء|cancel|disappointed|frustrated|terrible|no\s*response|refund)/iu;
const ARABIC_CHAR_PATTERN = /[\u0600-\u06FF]/;

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, Math.round(value * 1000) / 1000));
}

function isArabicChat(messages: ChatMessage[], chatName: string): boolean {
  return messages.some((m) => ARABIC_CHAR_PATTERN.test(m.text)) || ARABIC_CHAR_PATTERN.test(chatName);
}

function buildFollowUpDraft(
  classification: PredictiveClassification,
  chatName: string,
  arabic: boolean
): string | undefined {
  const firstName = chatName.split(/\s+/)[0] || '';
  if (classification === 'hot_lead') {
    return arabic
      ? `أهلاً ${firstName ? `يا ${firstName}` : 'بك'}، حبيت أتابع معاك بخصوص العرض اللي اتكلمنا فيه. هل تحب نأكدلك الحجز النهارده أو عندك أي استفسار قبل ما نبدأ؟`
      : `Hi ${firstName || 'there'}, following up on our earlier chat—would you like to go ahead and confirm your order today, or is there any detail I can clarify?`;
  }
  if (classification === 'churn_risk') {
    return arabic
      ? `أهلاً ${firstName ? `يا ${firstName}` : 'بك'}، لاحظنا إننا متواصلناش من فترة وحابين نطمن لو في أي حاجة نقدر نساعدك بيها أو عرض خاص يناسب احتياجك حالياً.`
      : `Hi ${firstName || 'there'}, we noticed it has been a little while since we last spoke and wanted to check in—is there anything we can help with or improve for you?`;
  }
  return undefined;
}

/**
 * Kumo-inspired Predictive Lead & Churn Scoring.
 * Computes buyProbability (0..1) and churnRisk (0..1) from recency, buying signals,
 * objections, and conversation momentum without LLM cost.
 */
export function computePredictiveScore(input: {
  brandId?: string;
  chat: ChatSummary;
  messages: ChatMessage[];
  dossier?: ContactDossier;
  now?: number;
}): PredictiveChatScore {
  const brandId = input.brandId ?? 'default';
  const now = input.now ?? Date.now();
  const contactMsgs = input.messages.filter((m) => !m.isFromMe);
  const lastMsg = input.messages.at(-1);
  const lastContactMsg = contactMsgs.at(-1);
  const lastMessageAt = lastMsg?.timestamp ?? input.chat.lastTimestamp ?? now;
  const hoursSinceContact = Math.max(0, (now - (lastContactMsg?.timestamp ?? lastMessageAt)) / 3_600_000);

  let buyScore = 0.15;
  let churnScore = 0.1;
  const factors: string[] = [];

  const recentContactText = contactMsgs.slice(-5).map((m) => m.text).join(' ');
  const analysis = analyzeSalesSignals(recentContactText, 'discovery');

  if (analysis.signals.includes('ready_to_buy')) {
    buyScore += 0.48;
    factors.push('ready_to_buy_signal');
  }
  if (analysis.signals.includes('price_inquiry')) {
    buyScore += 0.25;
    factors.push('price_inquiry');
  }
  if (analysis.signals.includes('urgency')) {
    buyScore += 0.18;
    factors.push('urgency_signal');
  }
  if (analysis.signals.includes('trust_check') || analysis.signals.includes('comparison')) {
    buyScore += 0.12;
    factors.push('active_evaluation');
  }

  // Unanswered customer inquiry with buying intent -> Hot Lead opportunity
  if (lastMsg && !lastMsg.isFromMe && analysis.isSalesRelevant && hoursSinceContact <= 48) {
    buyScore += 0.15;
    factors.push('awaiting_followup');
  }

  // Stage boost from dossier
  if (input.dossier?.stage === 'negotiation' || input.dossier?.stage === 'qualified') {
    buyScore += 0.15;
    factors.push(`stage_${input.dossier.stage}`);
  }

  // Churn / Ghosting signals
  if (FRUSTRATION_PATTERN.test(recentContactText)) {
    churnScore += 0.45;
    factors.push('frustration_detected');
  }
  if (analysis.signals.includes('ghosting_risk') || analysis.signals.includes('hesitation')) {
    churnScore += 0.25;
    factors.push('hesitation_or_ghosting');
  }
  if (analysis.objection) {
    churnScore += 0.15;
    factors.push(`objection_${analysis.objection}`);
  }
  if (hoursSinceContact >= 72 && input.messages.length >= 2) {
    churnScore += 0.35;
    factors.push('inactive_72h_plus');
  } else if (hoursSinceContact >= 36 && input.messages.length >= 2) {
    churnScore += 0.18;
    factors.push('cooling_thread_36h');
  }
  if (input.dossier?.stage === 'customer' || input.dossier?.stage === 'vip') {
    if (hoursSinceContact >= 72) {
      churnScore += 0.15;
      factors.push('existing_customer_silent');
    }
  }

  const buyProbability = clamp01(buyScore);
  const churnRisk = clamp01(churnScore);

  let classification: PredictiveClassification = 'neutral';
  if (churnRisk >= 0.65 && churnRisk >= buyProbability) {
    classification = 'churn_risk';
  } else if (buyProbability >= 0.65) {
    classification = 'hot_lead';
  } else if (buyProbability >= 0.4) {
    classification = 'warm';
  }

  const arabic = isArabicChat(input.messages, input.chat.name);
  return {
    brandId,
    chatId: input.chat.id,
    chatName: input.chat.name,
    buyProbability,
    churnRisk,
    classification,
    factors: Array.from(new Set(factors)),
    suggestedFollowUp: buildFollowUpDraft(classification, input.chat.name, arabic),
    lastMessageAt,
    computedAt: now
  };
}

function rowToPredictiveScore(row: unknown): PredictiveChatScore | undefined {
  if (!isRecord(row)) return undefined;
  const cls = row.classification;
  if (
    typeof row.brand_id !== 'string' ||
    typeof row.chat_id !== 'string' ||
    typeof row.chat_name !== 'string' ||
    typeof row.buy_probability !== 'number' ||
    typeof row.churn_risk !== 'number' ||
    (cls !== 'hot_lead' && cls !== 'churn_risk' && cls !== 'warm' && cls !== 'neutral') ||
    typeof row.last_message_at !== 'number' ||
    typeof row.computed_at !== 'number'
  ) {
    return undefined;
  }
  const parsedFactors = typeof row.factors_json === 'string' ? parseJsonSafe(row.factors_json) : [];
  const factors = Array.isArray(parsedFactors)
    ? parsedFactors.filter((f): f is string => typeof f === 'string')
    : [];
  return {
    brandId: row.brand_id,
    chatId: row.chat_id,
    chatName: row.chat_name,
    buyProbability: row.buy_probability,
    churnRisk: row.churn_risk,
    classification: cls,
    factors,
    suggestedFollowUp: typeof row.suggested_followup === 'string' ? row.suggested_followup : undefined,
    lastMessageAt: row.last_message_at,
    computedAt: row.computed_at
  };
}

export class PredictiveScoreStore {
  constructor(private readonly db: Database) {
    runMigrations(this.db, 'sales.predictive', [{ version: 1, name: 'baseline', up: () => {
      db.run(`
        CREATE TABLE IF NOT EXISTS predictive_scores (
          brand_id TEXT NOT NULL,
          chat_id TEXT NOT NULL,
          chat_name TEXT NOT NULL,
          buy_probability REAL NOT NULL,
          churn_risk REAL NOT NULL,
          classification TEXT NOT NULL CHECK (classification IN ('hot_lead', 'churn_risk', 'warm', 'neutral')),
          factors_json TEXT NOT NULL DEFAULT '[]',
          suggested_followup TEXT,
          last_message_at INTEGER NOT NULL,
          computed_at INTEGER NOT NULL,
          PRIMARY KEY (brand_id, chat_id)
        );
      `);
      db.run(
        'CREATE INDEX IF NOT EXISTS idx_predictive_scores_rank ON predictive_scores(brand_id, classification, buy_probability DESC, churn_risk DESC);'
      );
    } }]);
  }

  upsert(score: PredictiveChatScore): void {
    this.db.run(
      `INSERT INTO predictive_scores
        (brand_id, chat_id, chat_name, buy_probability, churn_risk, classification, factors_json, suggested_followup, last_message_at, computed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(brand_id, chat_id) DO UPDATE SET
         chat_name = excluded.chat_name,
         buy_probability = excluded.buy_probability,
         churn_risk = excluded.churn_risk,
         classification = excluded.classification,
         factors_json = excluded.factors_json,
         suggested_followup = excluded.suggested_followup,
         last_message_at = excluded.last_message_at,
         computed_at = excluded.computed_at;`,
      [
        score.brandId,
        score.chatId,
        score.chatName,
        score.buyProbability,
        score.churnRisk,
        score.classification,
        JSON.stringify(score.factors),
        score.suggestedFollowUp ?? null,
        score.lastMessageAt,
        score.computedAt
      ]
    );
  }

  list(brandId = 'default', limit = 100): PredictiveChatScore[] {
    const capped = Math.max(1, Math.min(500, Math.floor(limit) || 100));
    const rows = this.db
      .query(
        `SELECT * FROM predictive_scores
         WHERE brand_id = ?
         ORDER BY
           CASE classification
             WHEN 'hot_lead' THEN 1
             WHEN 'churn_risk' THEN 2
             WHEN 'warm' THEN 3
             ELSE 4
           END ASC,
           MAX(buy_probability, churn_risk) DESC
         LIMIT ?;`
      )
      .all(brandId, capped);
    return rows.flatMap((row) => {
      const score = rowToPredictiveScore(row);
      return score ? [score] : [];
    });
  }

  get(brandId: string, chatId: string): PredictiveChatScore | undefined {
    const row = this.db
      .query('SELECT * FROM predictive_scores WHERE brand_id = ? AND chat_id = ? LIMIT 1;')
      .get(brandId, chatId);
    return rowToPredictiveScore(row);
  }
}
