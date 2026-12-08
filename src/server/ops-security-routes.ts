import type { Hono } from 'hono';
import type { MemoryStore } from '../domain/memory-store';
import type { AiUsageLedger } from '../ai/usage-ledger';
import type { AiTrafficRadar } from './ai-traffic-radar';
import { auditKeyTransparency } from '../security/key-transparency';
import { canSendFreeformMessage, getReplyWindowStatus } from '../crm/compliance-guard';

export interface OpsSecurityRouteDeps {
  memoryStore: MemoryStore;
  usageLedger: AiUsageLedger;
  trafficRadar: AiTrafficRadar;
}

/**
 * Registers clean-room security, compliance, AI usage, and traffic radar endpoints.
 */
export function registerOpsSecurityRoutes(app: Hono, deps: OpsSecurityRouteDeps): void {
  app.get('/api/security/key-transparency', async (c) => {
    const allowFallback = c.req.query('fallback') !== 'false';
    try {
      const report = await auditKeyTransparency({ allowFallback });
      return c.json(report);
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'Key transparency audit failed' },
        502,
      );
    }
  });

  app.get('/api/crm/contacts/:chatId/compliance', (c) => {
    const chatId = c.req.param('chatId');
    const chat = deps.memoryStore.getChat(chatId);
    const messages = deps.memoryStore.getMessages(chatId, 25);
    const lastInbound = messages.toReversed().find((m) => !m.isFromMe);
    const lastInboundAtMs = lastInbound?.timestamp ?? 0;
    const window = getReplyWindowStatus(lastInboundAtMs);
    const eligibility = canSendFreeformMessage({
      lastInboundAtMs,
      optedOut: false,
    });
    return c.json({
      chatId,
      knownChat: Boolean(chat),
      lastInboundAtMs,
      window,
      eligibility,
    });
  });

  app.get('/api/ai/usage', (c) => {
    const accountId = c.req.query('accountId') || undefined;
    const summary = deps.usageLedger.summary(accountId);
    const recent = deps.usageLedger.listRecent(25, accountId);
    return c.json({ summary, recent });
  });

  app.get('/api/ops/ai-traffic', (c) => {
    const limitParam = Number(c.req.query('limit') ?? 50);
    const limit = Number.isFinite(limitParam) ? limitParam : 50;
    return c.json({
      summary: deps.trafficRadar.getSummary(),
      events: deps.trafficRadar.listEvents(limit),
    });
  });

  app.post('/api/ops/ai-traffic/inspect', async (c) => {
    const rawBody: unknown = await c.req.json().catch(() => ({}));
    const body = typeof rawBody === 'object' && rawBody !== null && !Array.isArray(rawBody)
      ? Object.fromEntries(Object.entries(rawBody))
      : {};
    const path = typeof body.path === 'string' && body.path.startsWith('/') ? body.path : '/start';
    const headers = new Headers();
    if (typeof body.userAgent === 'string') headers.set('user-agent', body.userAgent);
    if (typeof body.referer === 'string') headers.set('referer', body.referer);
    const syntheticReq = new Request(`https://localhost${path}`, { headers });
    return c.json(deps.trafficRadar.inspectRequest(syntheticReq));
  });
}
