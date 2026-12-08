export type ContextTypeTarget = 'memory' | 'fold' | 'experience' | 'skill';

export type RetrievalIntentClass =
  | 'trivial_greeting'
  | 'trivial_ack'
  | 'pricing_or_offer'
  | 'order_or_commitment'
  | 'support_or_objection'
  | 'preference_or_profile'
  | 'general_inquiry';

export interface TypedRetrievalQuery {
  contextType: ContextTypeTarget;
  queryText: string;
  targetLevel: 0 | 1 | 2;
  limit: number;
  eventsTimeDecayProtection: boolean;
}

export interface RetrievalQueryPlan {
  shouldRetrieve: boolean;
  intentClass: RetrievalIntentClass;
  reasoning: string;
  queries: TypedRetrievalQuery[];
}

const GREETING_PATTERNS = [
  /^(hi|hello|hey|good\s+(morning|afternoon|evening)|marhaba|salam|ahlan)[!.\s؟?]*$/i,
  /^(السلام\s+عليكم|وعليكم\s+السلام|صباح\s+الخير|مساء\s+الخير|اهلا|أهلا|مرحبا|هلا|ازيك|إزيك|عامل\s+ايه|اخبارك)[!.\s؟?]*$/u,
];

const ACK_PATTERNS = [
  /^(ok|okay|k|thanks|thank\s+you|thx|got\s+it|cool|nice|sure|yes|no|yep|nope)[!.\s؟?]*$/i,
  /^(تمام|اوكي|أوكي|ماشي|حاضر|شكراً|شكرا|تسلم|يعطيك\s+العافيه|يسلمو|نعم|لا|ايوة|أيوه|ممتاز)[!.\s؟?]*$/u,
];

const EMOJI_OR_PUNCT_ONLY = /^[\p{P}\p{S}\s]+$/u;

const PRICING_TERMS = /(price|cost|quote|discount|offer|package|plan|سعر|اسعار|أسعار|بكج|عرض|خصم|تكلفة|بكام|كم\s+السعر|فاتورة)/i;
const COMMITMENT_TERMS = /(order|delivery|ship|track|promise|appointment|booking|when|status|موعد|طلب|شحن|توصيل|حجز|وعدتني|اتفقنا|فين|متى)/i;
const SUPPORT_TERMS = /(issue|problem|error|broken|refund|cancel|complaint|angry|delay|مشكلة|عطل|استرجاع|الغاء|إلغاء|شكوى|تأخير|زعلان|غلط)/i;
const PREFERENCE_TERMS = /(prefer|always|never|style|language|voice|call|email|بحب|بفضل|دايما|دائماً|فويس|صوت|اتصال|بالعربي|بالانجليزي)/i;

/**
 * Deterministic, zero-LLM Turn Intent Analyzer inspired by OpenViking's QueryPlanner.
 * Skips memory/graph retrieval on trivial greetings/acks to minimize latency and prompt bloat,
 * while emitting scoped TypedRetrievalQuery objects for substantive turns.
 */
export function planRetrievalIntent(messageText: string, options: { hasQuotedReply?: boolean } = {}): RetrievalQueryPlan {
  const trimmed = (messageText ?? '').trim();
  const normalizedSymbolCheck = trimmed.replace(/(?:\u200D|\uFE0F)/g, '');

  if (!trimmed || EMOJI_OR_PUNCT_ONLY.test(normalizedSymbolCheck)) {
    return {
      shouldRetrieve: false,
      intentClass: 'trivial_ack',
      reasoning: 'Empty or emoji-only turn needs no historical memory retrieval.',
      queries: [],
    };
  }

  if (!options.hasQuotedReply && trimmed.length <= 40) {
    if (GREETING_PATTERNS.some((re) => re.test(trimmed))) {
      return {
        shouldRetrieve: false,
        intentClass: 'trivial_greeting',
        reasoning: 'Pure greeting turn; recent conversation window is sufficient.',
        queries: [],
      };
    }
    if (ACK_PATTERNS.some((re) => re.test(trimmed))) {
      return {
        shouldRetrieve: false,
        intentClass: 'trivial_ack',
        reasoning: 'Pure acknowledgment turn; skip redundant memory injection.',
        queries: [],
      };
    }
  }

  const queries: TypedRetrievalQuery[] = [];
  let intentClass: RetrievalIntentClass = 'general_inquiry';
  let reasoning = 'General inquiry: retrieve L1 memory overview and relevant compressed folds.';

  if (SUPPORT_TERMS.test(trimmed)) {
    intentClass = 'support_or_objection';
    reasoning = 'Support/objection signal: prioritize proven resolution experiences and recent event memories.';
    queries.push(
      { contextType: 'experience', queryText: trimmed, targetLevel: 1, limit: 3, eventsTimeDecayProtection: false },
      { contextType: 'memory', queryText: trimmed, targetLevel: 1, limit: 6, eventsTimeDecayProtection: true },
      { contextType: 'fold', queryText: trimmed, targetLevel: 0, limit: 3, eventsTimeDecayProtection: true }
    );
  } else if (PRICING_TERMS.test(trimmed)) {
    intentClass = 'pricing_or_offer';
    reasoning = 'Pricing/offer signal: retrieve customer preferences, offer memories, and negotiation experiences.';
    queries.push(
      { contextType: 'memory', queryText: trimmed, targetLevel: 1, limit: 6, eventsTimeDecayProtection: true },
      { contextType: 'experience', queryText: trimmed, targetLevel: 1, limit: 2, eventsTimeDecayProtection: false },
      { contextType: 'skill', queryText: trimmed, targetLevel: 0, limit: 3, eventsTimeDecayProtection: false }
    );
  } else if (COMMITMENT_TERMS.test(trimmed)) {
    intentClass = 'order_or_commitment';
    reasoning = 'Order/commitment signal: retrieve recent events and compressed conversation folds.';
    queries.push(
      { contextType: 'memory', queryText: trimmed, targetLevel: 2, limit: 6, eventsTimeDecayProtection: true },
      { contextType: 'fold', queryText: trimmed, targetLevel: 1, limit: 4, eventsTimeDecayProtection: true }
    );
  } else if (PREFERENCE_TERMS.test(trimmed)) {
    intentClass = 'preference_or_profile';
    reasoning = 'Preference/profile signal: retrieve evergreen customer preferences and style rules.';
    queries.push(
      { contextType: 'memory', queryText: trimmed, targetLevel: 1, limit: 6, eventsTimeDecayProtection: true },
      { contextType: 'skill', queryText: trimmed, targetLevel: 0, limit: 3, eventsTimeDecayProtection: false }
    );
  } else {
    queries.push(
      { contextType: 'memory', queryText: trimmed, targetLevel: 1, limit: 5, eventsTimeDecayProtection: true },
      { contextType: 'fold', queryText: trimmed, targetLevel: 0, limit: 2, eventsTimeDecayProtection: true },
      { contextType: 'experience', queryText: trimmed, targetLevel: 0, limit: 2, eventsTimeDecayProtection: false }
    );
  }

  return {
    shouldRetrieve: true,
    intentClass,
    reasoning,
    queries,
  };
}
