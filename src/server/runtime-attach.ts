import { createHash, timingSafeEqual } from 'node:crypto';
import type { ProcessLifecycleCoordinator } from './lifecycle';

const MAX_BODY_BYTES = 4096;
const PROTOCOL_VERSION = 1;
const ATTACH_PATH = '/internal/runtime/v1/attach';
const ATTACH_SCOPE = 'runtime:attach';

export interface RuntimeAttachConfig {
  token: string;
  runtimeId: string;
  port: number;
}

function validateConfig(config: RuntimeAttachConfig, allowEphemeral: boolean): void {
  if (!/^[A-Za-z0-9_-]{43,128}$/.test(config.token) ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(config.runtimeId) ||
      !Number.isInteger(config.port) || config.port < (allowEphemeral ? 0 : 1) || config.port > 65535) {
    throw new Error('Invalid runtime attach configuration; require a dedicated random token, runtime UUID and loopback port');
  }
}

/** Opt-in only. Partial configuration must not silently enable or disable access. */
export function readRuntimeAttachConfig(env: Readonly<Record<string, string | undefined>>): RuntimeAttachConfig | undefined {
  const { RUNTIME_ATTACH_TOKEN: token, RUNTIME_ATTACH_ID: runtimeId, RUNTIME_ATTACH_PORT: port } = env;
  if (token === undefined && runtimeId === undefined && port === undefined) return undefined;
  const config = { token: token ?? '', runtimeId: runtimeId ?? '', port: Number(port ?? '') };
  validateConfig(config, false);
  if (config.token === env.AGENT_DASHBOARD_TOKEN || config.token === env.AGENT_CAPABILITIES_OWNER_TOKEN) {
    throw new Error('Runtime attach requires a separate credential');
  }
  if (!port || !/^\d+$/.test(port)) throw new Error('Invalid runtime attach port');
  return config;
}

const digest = (value: string) => createHash('sha256').update(value).digest();

function reply(status: number, body: Record<string, unknown>): Response {
  return Response.json(body, { status, headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });
}

function denial(status: number, code: string): Response {
  return reply(status, { error: { code } });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Local machine-to-machine negotiation boundary, separate from the dashboard.
 * G03 admits only the handshake, not tool execution or account access.
 * The token is supplied out of band and is never echoed or persisted here.
 */
export function startRuntimeAttachGateway(config: RuntimeAttachConfig, isReady: () => boolean = () => true) {
  validateConfig(config, true);
  const expected = digest(config.token);
  const runtimeId = config.runtimeId;
  return Bun.serve({
    hostname: '127.0.0.1',
    port: config.port,
    maxRequestBodySize: MAX_BODY_BYTES,
    idleTimeout: 5,
    async fetch(request, server) {
      const url = new URL(request.url);
      const authority = `127.0.0.1:${server.port}`;
      if (server.requestIP(request)?.address !== '127.0.0.1' ||
          request.headers.get('host') !== authority || url.host !== authority ||
          request.headers.has('origin') || request.headers.has('forwarded') ||
          Array.from(request.headers.keys()).some((name) => name.startsWith('x-forwarded-'))) {
        return denial(403, 'FORBIDDEN');
      }
      if (url.pathname !== ATTACH_PATH) return denial(404, 'NOT_FOUND');
      if (url.search || request.method !== 'POST') return denial(400, 'INVALID_ARGUMENT');
      const authorization = /^Bearer ([A-Za-z0-9_-]{43,128})$/.exec(request.headers.get('authorization') ?? '');
      if (!authorization?.[1] || !timingSafeEqual(digest(authorization[1]), expected)) {
        return denial(401, 'UNAUTHENTICATED');
      }
      if (request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
        return denial(415, 'INVALID_ARGUMENT');
      }
      const length = request.headers.get('content-length');
      if (length !== null && (!/^\d+$/.test(length) || Number(length) > MAX_BODY_BYTES)) {
        return denial(413, 'INVALID_ARGUMENT');
      }
      let body: unknown;
      try {
        // Bun enforces the configured byte limit on the actual request body,
        // including chunked transfer. Never trust Content-Length alone.
        const raw = await request.text();
        body = JSON.parse(raw);
        // The accepted schema is flat. Count raw member tokens before JSON.parse
        // can silently collapse duplicates (including escaped key aliases).
        let members = 0;
        for (const token of raw.matchAll(/"(?:\\.|[^"\\])*"/gu)) {
          if (/^\s*:/.test(raw.slice(token.index + token[0].length))) members++;
        }
        if (members !== 3) return denial(400, 'INVALID_ARGUMENT');
      } catch {
        return denial(400, 'INVALID_ARGUMENT');
      }
      if (!isRecord(body) || Object.keys(body).length !== 3 ||
          typeof body.runtimeId !== 'string' || typeof body.protocolVersion !== 'number' ||
          typeof body.scope !== 'string') return denial(400, 'INVALID_ARGUMENT');
      if (body.runtimeId !== runtimeId || body.scope !== ATTACH_SCOPE) return denial(403, 'FORBIDDEN');
      if (body.protocolVersion !== PROTOCOL_VERSION) return denial(409, 'VERSION_MISMATCH');
      if (!isReady()) return denial(503, 'UNAVAILABLE');
      return reply(200, { runtimeId, protocolVersion: PROTOCOL_VERSION, grants: [ATTACH_SCOPE] });
    },
  });
}


/** Reserve the attach listener before starting any provider or background work. */
export async function bootWithRuntimeAttach<T>(
  config: RuntimeAttachConfig | undefined,
  lifecycle: Pick<ProcessLifecycleCoordinator, 'register'>,
  boot: (attachPort?: number) => Promise<T>
): Promise<T> {
  if (!config) return boot();
  let ready = false;
  const server = startRuntimeAttachGateway(config, () => ready);
  const stop = async () => {
    ready = false;
    await server.stop(true);
  };
  const unregister = lifecycle.register('runtime_attach_gateway', 'stop_ingestion', stop);
  try {
    const result = await boot(server.port);
    ready = true;
    return result;
  } catch (error) {
    unregister();
    await stop();
    throw error;
  }
}
