import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import type { Context, Hono } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';

const SESSION_COOKIE = 'wa_owner_session';
const SESSION_SECONDS = 12 * 60 * 60;
// Non-secret UI epoch: independent randomness from the cookie, never accepted as proof of access.
const SESSION_EPOCH_SPACE = 2 ** 21;
const SESSION_EPOCH_BASE = randomInt(0, 2 ** 32) * SESSION_EPOCH_SPACE;
let sessionEpochSequence = 0;

interface BrowserSession { expiresAt: number; epoch: number }

export interface DashboardAuth {
  (context: Context): boolean;
  /** Only for a currently live browser cookie verified by this registration. */
  browserSessionEpoch(context: Context): number | undefined;
}

function sha256Digest(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

function matchesToken(provided: string, expected: string): boolean {
  if (!provided || !expected) return false;
  return timingSafeEqual(sha256Digest(provided), sha256Digest(expected));
}

function isLoopback(host: string, maxDepth = 1): boolean {
  if (maxDepth < 1) return false;
  return ['localhost', '127.0.0.1', '::1', '[::1]'].includes(host.toLowerCase());
}

export function assertSafeDashboardBind(host: string, ownerToken: string): void {
  if (!isLoopback(host) && ownerToken.length < 24) {
    throw new Error('AGENT_DASHBOARD_TOKEN of at least 24 characters is required for a non-loopback HOST');
  }
}

function resolveCookieSecurity(c: { req: { url: string; header: (name: string) => string | undefined } }): boolean {
  const reqUrl = new URL(c.req.url);
  const forwardedProto = c.req.header('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();
  const forwardedHost = c.req.header('x-forwarded-host')?.split(',')[0]?.trim();
  const hostHeader = forwardedHost || c.req.header('host') || reqUrl.hostname;
  const hostname = hostHeader.startsWith('[')
    ? hostHeader.slice(0, hostHeader.indexOf(']') + 1)
    : hostHeader.split(':')[0] || reqUrl.hostname;
  const isHttps = forwardedProto === 'https' || reqUrl.protocol === 'https:';
  return isHttps || (!isLoopback(hostname) && forwardedProto !== 'http');
}

const appOwnerCheckers = new WeakMap<Hono, (context: Context) => boolean>();
const appOpenLocal = new WeakSet<Hono>();

export function isAppOwnerSession(app: Hono, context: Context): boolean {
  return appOwnerCheckers.get(app)?.(context) ?? false;
}

export function isAppOpenLocal(app: Hono): boolean {
  return appOpenLocal.has(app);
}

export function registerDashboardAuth(app: Hono, token: string): DashboardAuth {
  const sessions = new Map<string, BrowserSession>();
  const verifiedOwners = new WeakSet<Context>();

  function readSession(cookie: string | undefined): BrowserSession | undefined {
    if (!cookie) return undefined;
    const session = sessions.get(cookie);
    if (!session) return undefined;
    if (session.expiresAt <= Date.now()) {
      sessions.delete(cookie);
      return undefined;
    }
    return session;
  }

  function authenticated(headers: { authorization?: string; cookie?: string }, maxDepth = 1): boolean {
    if (maxDepth < 1) return false;
    const bearer = /^Bearer\s+(.+)$/i.exec(headers.authorization ?? '');
    return (bearer?.[1] !== undefined && matchesToken(bearer[1], token)) ||
      readSession(headers.cookie) !== undefined;
  }

  app.get('/api/auth/status', (c) => {
    c.header('Cache-Control', 'no-store');
    return c.json({
      required: Boolean(token),
      authenticated: !token || authenticated({
        authorization: c.req.header('authorization'),
        cookie: getCookie(c, SESSION_COOKIE)
      })
    });
  });

  app.post('/api/auth/session', async (c) => {
    if (!token) return c.json({ authenticated: true });
    const payload = await c.req.json().catch(() => null);
    if (!payload || typeof payload.token !== 'string' || payload.token.length > 512 ||
        !matchesToken(payload.token, token)) {
      return c.json({ error: 'Invalid owner access token' }, 401);
    }

    if (sessionEpochSequence >= SESSION_EPOCH_SPACE - 1) {
      c.header('Cache-Control', 'no-store');
      return c.json({ error: 'Owner session unavailable' }, 503);
    }
    for (const [id, current] of sessions) {
      if (current.expiresAt <= Date.now()) sessions.delete(id);
    }
    if (sessions.size >= 64) {
      const oldestKey = sessions.keys().next().value;
      if (oldestKey !== undefined) sessions.delete(oldestKey);
    }

    const sessionId = crypto.randomUUID();
    const epoch = SESSION_EPOCH_BASE + ++sessionEpochSequence;
    sessions.set(sessionId, { expiresAt: Date.now() + SESSION_SECONDS * 1000, epoch });
    setCookie(c, SESSION_COOKIE, sessionId, {
      httpOnly: true,
      sameSite: 'Strict',
      secure: resolveCookieSecurity(c),
      path: '/api',
      maxAge: SESSION_SECONDS
    });
    c.header('Cache-Control', 'no-store');
    return c.json({ authenticated: true });
  });

  app.delete('/api/auth/session', (c) => {
    const cookie = getCookie(c, SESSION_COOKIE);
    if (cookie) sessions.delete(cookie);
    deleteCookie(c, SESSION_COOKIE, {
      path: '/api',
      httpOnly: true,
      sameSite: 'Strict',
      secure: resolveCookieSecurity(c)
    });
    c.header('Cache-Control', 'no-store');
    return c.json({ authenticated: false });
  });

  const EXEMPT_PREFIXES = [
    '/api/auth/',
    '/api/webhooks/',
    '/api/funnel/',
    '/api/brands/',
    '/api/agent/',
    '/api/v1/',
    '/api/health',
    '/api/healthz',
    '/api/readyz'
  ];

  app.use('/api/*', async (c, next) => {
    if (!token) return next();
    const path = c.req.path;
    if (EXEMPT_PREFIXES.some((prefix) => path.startsWith(prefix))) {
      return next();
    }
    if (!authenticated({
      authorization: c.req.header('authorization'),
      cookie: getCookie(c, SESSION_COOKIE)
    })) {
      c.header('Cache-Control', 'no-store');
      return c.json({ error: 'Owner authentication required' }, 401);
    }
    verifiedOwners.add(c);
    return next();
  });

  if (!token) appOpenLocal.add(app);
  appOwnerCheckers.set(app, (context: Context) => {
    if (!token) return false;
    return verifiedOwners.has(context) || authenticated({
      authorization: context.req.header('authorization'),
      cookie: getCookie(context, SESSION_COOKIE)
    });
  });

  return Object.assign((context: Context) => verifiedOwners.has(context), {
    browserSessionEpoch(context: Context): number | undefined {
      if (!verifiedOwners.has(context)) return undefined;
      return readSession(getCookie(context, SESSION_COOKIE))?.epoch;
    },
  });
}
