/**
 * Shared shape and helpers for the built-in commerce connectors (one file per platform).
 */
import type { McpClientLike } from '../mcp-client-types';

export type ToolListEntry = Awaited<ReturnType<McpClientLike['listTools']>>['tools'][number];
export type ResourceListEntry = { uri: string; name: string; description?: string; mimeType?: string };

export interface ConnectorRuntime {
  presetId: string;
  baseUrl: string;
  headers: Record<string, string>;
  /** Headers minted per request (a short-lived token), merged over `headers`. */
  authHeaders?: () => Promise<Record<string, string>>;
  /** Called on a 401/403 so a minted token is dropped before the next call. */
  onAuthRejected?: () => void;
  pingPath: string;
  tools: ToolListEntry[];
  execute: (
    toolName: string,
    args: Record<string, unknown>,
    httpGet: (path: string, query?: Record<string, string | number | undefined>) => Promise<unknown>,
  ) => Promise<unknown>;
}

export function cleanStr(val: unknown): string {
  return typeof val === 'string' ? val.trim() : '';
}

export function clampLimit(val: unknown, fallback = 10, max = 25): number {
  const num = Number(val);
  if (!Number.isFinite(num) || num <= 0) return fallback;
  return Math.min(max, Math.floor(num));
}

function trimTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value[end - 1] === '/') end -= 1;
  return value.slice(0, end);
}

export function normalizeOriginUrl(raw: string, label: string): string {
  const trimmed = trimTrailingSlashes(raw.trim());
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    throw new Error(`${label} is not a valid URL`);
  }
  // Store credentials (WooCommerce Basic auth, Shopify tokens) ride on every request, so a
  // plaintext URL would hand them to anyone on the path.
  if (parsed.protocol !== 'https:') {
    throw new Error(`${label} must use https`);
  }
  if (parsed.username || parsed.password) {
    throw new Error(`${label} must not embed credentials`);
  }
  return `${parsed.origin}${trimTrailingSlashes(parsed.pathname)}`;
}
