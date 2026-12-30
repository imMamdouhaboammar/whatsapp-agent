/**
 * #1047: Salla access tokens for the built-in connector.
 *
 * A Salla access token lives 14 days and its refresh token works once: every refresh answers a
 * new pair. With the app's client id and secret and the store's refresh token, a fresh access
 * token is minted when the saved one is about to expire or Salla refuses it, and the new pair is
 * handed to `onRotated` at once so it is saved before anything else can use the old one.
 * Nothing here is logged, and failures never echo Salla's answer.
 */
import { isRecord } from '../records';

export const SALLA_TOKEN_URL = 'https://accounts.salla.sa/oauth2/token';
const MINT_TIMEOUT_MS = 10_000;
const EXPIRY_MARGIN_MS = 10 * 60_000;
const DEFAULT_LIFETIME_S = 14 * 24 * 3_600;

export interface SallaOAuthCredentials {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  /** The token saved with the connection, if any, and when it expires (ms epoch; unknown = until refused). */
  accessToken?: string;
  accessTokenExpiresAt?: number;
}

/** The connectorConfig keys a refresh rewrites. */
export interface SallaRotatedConfig extends Record<string, string> {
  accessToken: string;
  refreshToken: string;
  accessTokenExpiresAt: string;
}

export interface SallaTokenSource {
  token(): Promise<string>;
  invalidate(): void;
}

export function createSallaTokenSource(
  credentials: SallaOAuthCredentials,
  deps: { fetch: typeof fetch; now?: () => number; onRotated?: (config: SallaRotatedConfig) => void },
): SallaTokenSource {
  const now = deps.now ?? Date.now;
  let refreshToken = credentials.refreshToken;
  let cached = credentials.accessToken
    ? { value: credentials.accessToken, expiresAt: credentials.accessTokenExpiresAt ?? Number.POSITIVE_INFINITY }
    : undefined;
  let inflight: Promise<string> | undefined;

  const mint = async (): Promise<string> => {
    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      client_id: credentials.clientId,
      client_secret: credentials.clientSecret,
    });
    let response: Response;
    try {
      response = await deps.fetch(SALLA_TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8', Accept: 'application/json' },
        body: body.toString(),
        redirect: 'error',
        signal: AbortSignal.timeout(MINT_TIMEOUT_MS),
      });
    } catch {
      throw new Error('Salla login service did not answer. Try again shortly.');
    }
    const parsed: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      throw new Error(response.status === 400 || response.status === 401
        ? `Salla refused the refresh token or app credentials (HTTP ${response.status}). Reconnect Salla in Connections.`
        : `Salla login service answered HTTP ${response.status}. Try again shortly.`);
    }
    const record = isRecord(parsed) ? parsed : {};
    const token = typeof record.access_token === 'string' ? record.access_token : '';
    if (!token) throw new Error('Salla login service answered without an access token.');
    if (typeof record.refresh_token === 'string' && record.refresh_token) refreshToken = record.refresh_token;
    const lifetime = typeof record.expires_in === 'number' && record.expires_in > 0 ? record.expires_in : DEFAULT_LIFETIME_S;
    cached = { value: token, expiresAt: now() + lifetime * 1000 };
    // Saved before the token is used: the old refresh token is already spent at Salla.
    deps.onRotated?.({ accessToken: token, refreshToken, accessTokenExpiresAt: String(cached.expiresAt) });
    return token;
  };

  return {
    async token() {
      if (cached && now() < cached.expiresAt - EXPIRY_MARGIN_MS) return cached.value;
      // Parallel calls share one refresh: a second one would spend the rotated token.
      inflight ??= mint().finally(() => { inflight = undefined; });
      return inflight;
    },
    invalidate() {
      cached = undefined;
    },
  };
}
