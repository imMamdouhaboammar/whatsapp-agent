/**
 * Built-in MCP-shaped clients for e-commerce platforms that commonly do not
 * ship a hosted Streamable HTTP MCP endpoint for merchants (Salla KSA, Zid KSA,
 * Shopify Admin, WooCommerce REST, Amazon SP-API).
 *
 * Every outbound request passes through the SSRF-guarded pinned fetch
 * (`createMcpGuardedFetch`) so metadata/link-local blocking, DNS pinning, and
 * redirect rejection apply identically to remote MCP servers (FL-091).
 */
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { checkOutboundUrlDeliverable, type DnsLookup } from '../security/ssrf-guard';
import { describeError, logEvent } from '../observability/safe-log';
import type { McpClientLike, McpConnectionStoreLike, McpServerConfig } from './mcp-client-types';
import { buildAmazonRuntime } from './commerce/amazon';
import { createCommerceHttp } from './commerce/http';
import type { ConnectorRuntime, ResourceListEntry } from './commerce/runtime';
import { buildSallaRuntime } from './commerce/salla';
import { buildShopifyRuntime } from './commerce/shopify';
import { buildWooCommerceRuntime } from './commerce/woocommerce';
import { buildZidRuntime } from './commerce/zid';

export interface BuiltinConnectorOptions {
  /** Called with connector config values a platform rotated (Salla's single-use refresh token), to save them. */
  onCredentialsRotated?: (patch: Record<string, string>) => void;
}

/**
 * The saver a manager hands a built-in client: rotated values go into the live config, so a
 * reconnect in this process uses them, and into the sealed store, so a restart does too.
 */
export function rotatedCredentialsSaver(
  server: McpServerConfig, store: McpConnectionStoreLike | undefined,
): (patch: Record<string, string>) => void {
  return (patch) => {
    server.connectorConfig = { ...server.connectorConfig, ...patch };
    if (!server.id || !store?.mergeConnectorConfig) return;
    try {
      if (!store.mergeConnectorConfig(server.id, patch)) {
        logEvent('warn', 'mcp_connector_rotated_credentials_not_saved', { serverId: server.id });
      }
    } catch (err) {
      logEvent('warn', 'mcp_connector_rotated_credentials_not_saved', { serverId: server.id, error: describeError(err) });
    }
  };
}

function resolveRuntime(server: McpServerConfig, guardedFetch: typeof fetch, options: BuiltinConnectorOptions): ConnectorRuntime {
  const cfg = server.connectorConfig ?? {};
  switch (server.presetId) {
    case 'salla':
      return buildSallaRuntime(cfg, guardedFetch, options.onCredentialsRotated);
    case 'zid':
      return buildZidRuntime(cfg);
    case 'shopify':
      return buildShopifyRuntime(cfg);
    case 'woocommerce':
      return buildWooCommerceRuntime(cfg);
    case 'amazon':
      return buildAmazonRuntime(cfg, guardedFetch);
    default:
      throw new Error(`Unsupported built-in connector preset '${server.presetId ?? ''}'`);
  }
}

export function createBuiltinConnectorClient(
  server: McpServerConfig,
  guardedFetch: typeof fetch,
  dnsLookupImpl?: DnsLookup,
  connectorOptions: BuiltinConnectorOptions = {},
): McpClientLike {
  const runtime = resolveRuntime(server, guardedFetch, connectorOptions);
  const timeoutMs = server.timeoutMs ?? 15_000;

  const http = createCommerceHttp({ runtime, guardedFetch, timeoutMs });
  const httpGet = http.get;

  const overviewResource: ResourceListEntry = {
    uri: `connector://${runtime.presetId}/overview`,
    name: `${runtime.presetId} connector overview`,
    description: `Available read-only catalog and order tools for ${server.name} (${runtime.presetId}).`,
    mimeType: 'application/json',
  };

  return {
    async connect(_transport: Transport) {
      const deliverable = await checkOutboundUrlDeliverable(runtime.baseUrl, {
        blockMode: 'metadata-only',
        allowHttp: true,
        lookupImpl: dnsLookupImpl,
      });
      if (!deliverable.ok) {
        throw new Error(`Built-in connector '${server.name}' URL blocked by SSRF guard: ${deliverable.message}`);
      }
      // One probe, no retries: a retry wait could finish after the manager's connect deadline released this client.
      await http.ping(timeoutMs);
    },
    async ping(options) {
      await http.ping(options?.timeout ?? 5_000);
    },
    async listTools() {
      return { tools: runtime.tools };
    },
    async callTool(params) {
      try {
        const result = await runtime.execute(params.name, params.arguments ?? {}, httpGet);
        return {
          content: [{ type: 'text', text: JSON.stringify(result) }],
          isError: false,
        };
      } catch (err) {
        return {
          content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
          isError: true,
        };
      }
    },
    async listResources() {
      return { resources: [overviewResource] };
    },
    async listResourceTemplates() {
      return { resourceTemplates: [] };
    },
    async readResource(params) {
      if (params.uri !== overviewResource.uri) {
        throw new Error(`Unknown resource URI '${params.uri}'`);
      }
      return {
        contents: [
          {
            uri: overviewResource.uri,
            mimeType: 'application/json',
            text: JSON.stringify({
              presetId: runtime.presetId,
              serverName: server.name,
              tools: runtime.tools.map((t) => ({ name: t.name, description: t.description })),
            }),
          },
        ],
      };
    },
    async close() {
      // Built-in connectors are stateless HTTP over guardedFetch.
    },
  };
}
