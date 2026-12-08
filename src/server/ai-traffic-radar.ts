const MAX_TRAFFIC_EVENTS = 500;

const AI_REFERRER_DOMAINS: ReadonlyArray<{ pattern: RegExp; name: string }> = [
  { pattern: /(?:^|\.)chatgpt\.com$/i, name: 'ChatGPT' },
  { pattern: /(?:^|\.)chat\.openai\.com$/i, name: 'ChatGPT' },
  { pattern: /(?:^|\.)perplexity\.ai$/i, name: 'Perplexity' },
  { pattern: /(?:^|\.)claude\.ai$/i, name: 'Claude' },
  { pattern: /(?:^|\.)gemini\.google\.com$/i, name: 'Gemini' },
  { pattern: /(?:^|\.)copilot\.microsoft\.com$/i, name: 'Copilot' },
  { pattern: /(?:^|\.)grok\.com$/i, name: 'Grok' },
];

const AI_CRAWLER_SIGNATURES: ReadonlyArray<{ pattern: RegExp; name: string }> = [
  { pattern: /GPTBot/i, name: 'GPTBot' },
  { pattern: /OAI-SearchBot/i, name: 'OAI-SearchBot' },
  { pattern: /ChatGPT-User/i, name: 'ChatGPT-User' },
  { pattern: /ClaudeBot/i, name: 'ClaudeBot' },
  { pattern: /anthropic-ai/i, name: 'Anthropic-AI' },
  { pattern: /PerplexityBot/i, name: 'PerplexityBot' },
  { pattern: /Google-Extended/i, name: 'Google-Extended' },
  { pattern: /Bytespider/i, name: 'Bytespider' },
];

export interface AiTrafficClassification {
  kind: 'ai_referral' | 'ai_crawler' | null;
  source: string | null;
  path: string;
  userAgent: string;
  referer: string;
}

export interface AiTrafficEvent {
  id: string;
  kind: 'ai_referral' | 'ai_crawler';
  source: string;
  path: string;
  userAgent: string;
  referer: string;
  timestamp: number;
}

/**
 * Classifies an inbound HTTP request as an AI assistant referral or AI crawler.
 */
export function classifyAiTraffic(request: Request): AiTrafficClassification {
  const url = new URL(request.url);
  const userAgent = request.headers.get('user-agent') ?? '';
  const referer = request.headers.get('referer') ?? request.headers.get('referrer') ?? '';

  if (referer) {
    try {
      const refHost = new URL(referer).hostname;
      for (const entry of AI_REFERRER_DOMAINS) {
        if (entry.pattern.test(refHost)) {
          return {
            kind: 'ai_referral',
            source: entry.name,
            path: url.pathname,
            userAgent,
            referer,
          };
        }
      }
    } catch {
      // Malformed Referer headers are ignored; fall through to User-Agent inspection.
    }
  }

  for (const bot of AI_CRAWLER_SIGNATURES) {
    if (bot.pattern.test(userAgent)) {
      return {
        kind: 'ai_crawler',
        source: bot.name,
        path: url.pathname,
        userAgent,
        referer,
      };
    }
  }

  return { kind: null, source: null, path: url.pathname, userAgent, referer };
}

/**
 * Bounded ring-buffer tracker for AI referrals and AI crawlers hitting public routes.
 */
export class AiTrafficRadar {
  private readonly events: AiTrafficEvent[] = [];
  private readonly maxEvents: number;

  constructor(maxEvents: number = MAX_TRAFFIC_EVENTS) {
    this.maxEvents = Math.max(10, maxEvents);
  }

  inspectRequest(request: Request, now: number = Date.now()): {
    detected: boolean;
    event?: AiTrafficEvent;
  } {
    const cls = classifyAiTraffic(request);
    if (!cls.kind || !cls.source) {
      return { detected: false };
    }
    const event: AiTrafficEvent = {
      id: `trf_${crypto.randomUUID().slice(0, 8)}`,
      kind: cls.kind,
      source: cls.source,
      path: cls.path,
      userAgent: cls.userAgent,
      referer: cls.referer,
      timestamp: now,
    };
    if (this.events.length >= this.maxEvents) {
      this.events.shift();
    }
    this.events.push(event);
    return { detected: true, event };
  }

  listEvents(limit: number = 50): AiTrafficEvent[] {
    const safeLimit = Math.min(200, Math.max(1, Math.floor(limit)));
    return this.events.slice(-safeLimit).toReversed();
  }

  getSummary(): {
    totalEvents: number;
    referrals: number;
    crawlers: number;
    bySource: Record<string, number>;
  } {
    let referrals = 0;
    let crawlers = 0;
    const bySource: Record<string, number> = {};
    for (const evt of this.events) {
      if (evt.kind === 'ai_referral') referrals += 1;
      else crawlers += 1;
      bySource[evt.source] = (bySource[evt.source] ?? 0) + 1;
    }
    return {
      totalEvents: this.events.length,
      referrals,
      crawlers,
      bySource,
    };
  }
}
