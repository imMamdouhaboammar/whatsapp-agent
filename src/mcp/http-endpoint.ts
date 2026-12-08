import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import type { Context, Hono } from 'hono';
import { createWhatsAppMcpServer, type WhatsAppMcpServerDeps } from './server';
import type { McpToolTransport } from './tool-registry';

const FALLBACK_TRANSPORT: McpToolTransport = {
  getState: () => ({ state: 'disconnected', updatedAt: Date.now() }),
  sendMessage: async () => {
    throw new Error('WhatsApp transport is not enabled in this runtime profile');
  },
  sendReaction: async () => {
    throw new Error('WhatsApp transport is not enabled in this runtime profile');
  },
};

export interface McpHttpRouteDeps extends Omit<WhatsAppMcpServerDeps, 'whatsappClient'> {
  whatsappClient?: McpToolTransport;
  isAuthorized: (c: Context) => boolean | Promise<boolean>;
}

export function registerMcpHttpRoute(app: Hono, deps: McpHttpRouteDeps): void {
  app.all('/mcp', async (c) => {
    if (!(await deps.isAuthorized(c))) {
      return c.json({ error: 'Unauthorized' }, 401);
    }

    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });

    const server = createWhatsAppMcpServer({
      ...deps,
      whatsappClient: deps.whatsappClient ?? FALLBACK_TRANSPORT,
    });

    await server.connect(transport);
    try {
      return await transport.handleRequest(c.req.raw);
    } finally {
      await server.close().catch((err: unknown) => {
        console.warn('[MCP HTTP] server.close() failed:', err instanceof Error ? err.message : String(err));
      });
    }
  });
}
