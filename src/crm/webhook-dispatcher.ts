import { createHmac, randomBytes } from 'node:crypto';
import { WEBHOOK_EVENTS, type WebhookEndpoint, type WebhookEventName } from './types';

export const WEBHOOK_SECRET_PREFIX = 'whsec_';
const WEBHOOK_TIMEOUT_MS = 5000;

export function generateWebhookSecret(): string {
  return `${WEBHOOK_SECRET_PREFIX}${randomBytes(24).toString('base64url')}`;
}

export function signWebhookPayload(secret: string, timestamp: number, body: string): string {
  const signed = `${timestamp}.${body}`;
  return `sha256=${createHmac('sha256', secret).update(signed).digest('hex')}`;
}

export function isWebhookEvent(value: unknown): value is WebhookEventName {
  return typeof value === 'string' && (WEBHOOK_EVENTS as readonly string[]).includes(value);
}

export function normalizeWebhookEvents(input: unknown): WebhookEventName[] | null {
  if (!Array.isArray(input) || input.length === 0) return null;
  const out: WebhookEventName[] = [];
  for (const item of input) {
    if (!isWebhookEvent(item)) return null;
    if (!out.includes(item)) out.push(item);
  }
  return out;
}

const PRIVATE_IPV4_RE = /^(10\.|127\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.|0\.)/;

export function checkWebhookUrl(
  rawUrl: unknown,
  { allowPrivate = process.env.NODE_ENV === 'test' }: { allowPrivate?: boolean } = {},
): { ok: true; url: string } | { ok: false; message: string } {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return { ok: false, message: 'Webhook URL is required' };
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, message: 'Invalid webhook URL' };
  }
  if (parsed.protocol !== 'https:' && !(allowPrivate && parsed.protocol === 'http:')) {
    return { ok: false, message: 'Webhook URL must use HTTPS' };
  }
  const host = parsed.hostname.toLowerCase();
  if (!allowPrivate) {
    if (host === 'localhost' || host === '::1' || host.endsWith('.local') || PRIVATE_IPV4_RE.test(host)) {
      return { ok: false, message: 'Private or loopback webhook hosts are not allowed' };
    }
  }
  return { ok: true, url: parsed.toString() };
}

export interface WebhookDeliveryResult {
  statusCode?: number;
  ok: boolean;
  error?: string;
  durationMs: number;
}

export async function deliverWebhookEvent(
  endpoint: Pick<WebhookEndpoint, 'url'>,
  secret: string,
  event: string,
  payload: Record<string, unknown>,
  fetchImpl: typeof fetch = fetch,
): Promise<WebhookDeliveryResult> {
  const started = Date.now();
  const timestamp = Math.floor(started / 1000);
  const body = JSON.stringify({ event, timestamp, data: payload });
  const signature = signWebhookPayload(secret, timestamp, body);

  try {
    const res = await fetchImpl(endpoint.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-WA-Event': event,
        'X-WA-Timestamp': String(timestamp),
        'X-WA-Signature-256': signature,
      },
      body,
      signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
    });
    return {
      statusCode: res.status,
      ok: res.ok,
      error: res.ok ? undefined : `HTTP ${res.status}`,
      durationMs: Date.now() - started,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Webhook request failed',
      durationMs: Date.now() - started,
    };
  }
}
