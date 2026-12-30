import { describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { createBuiltinConnectorClient, rotatedCredentialsSaver } from '../src/mcp/builtin-commerce-connectors';
import { createSallaTokenSource, SALLA_TOKEN_URL } from '../src/mcp/commerce/salla-oauth';
import type { McpServerConfig } from '../src/mcp/mcp-client-types';
import { McpConnectionStore } from '../src/mcp/mcp-connection-store';
import { resolveMcpSecretBox } from '../src/mcp/mcp-secret-box';

// #1047: Salla refresh-token rotation over a stubbed token endpoint and Admin API. No Salla host is called.
const CREDS = {
  refreshToken: ['ory', 'rt', 'first'].join('_'),
  clientId: 'salla-client-test',
  clientSecret: ['salla', 'secret', 'test'].join('-'),
};

function stub(apiStatuses: number[] = [], mintStatus = 200) {
  let minted = 0;
  const mints: string[] = [];
  const bearers: string[] = [];
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : input.toString();
    if (url === SALLA_TOKEN_URL) {
      minted += 1;
      mints.push(typeof init?.body === 'string' ? init.body : '');
      if (mintStatus !== 200) return new Response(JSON.stringify({ error: 'invalid_grant', hint: 'echo-me-not' }), { status: mintStatus });
      return new Response(JSON.stringify({
        access_token: `ory_at_minted-${minted}`, refresh_token: `ory_rt_rotated-${minted}`, expires_in: 1_209_600,
      }), { status: 200 });
    }
    bearers.push(new Headers(init?.headers).get('authorization') ?? '');
    const status = apiStatuses.shift() ?? 200;
    return new Response(JSON.stringify(status === 200 ? { data: [] } : { error: {} }), { status });
  }) as typeof fetch;
  return { fetcher, mints, bearers, minted: () => minted };
}

const salla = (fetcher: typeof fetch, cfg: Record<string, string>, onCredentialsRotated?: (p: Record<string, string>) => void) =>
  createBuiltinConnectorClient({ name: 'salla', presetId: 'salla', transport: 'builtin', connectorConfig: cfg }, fetcher, undefined, { onCredentialsRotated });

describe('Salla token refresh with rotation (#1047)', () => {
  test('a call mints a token, sends it, and hands over the rotated pair', async () => {
    const s = stub();
    const saved: Array<Record<string, string>> = [];
    const result = await salla(s.fetcher, CREDS, (p) => saved.push(p)).callTool({ name: 'list_orders', arguments: {} });
    expect(result.isError).toBe(false);
    expect(s.mints[0]).toContain('grant_type=refresh_token');
    expect(s.mints[0]).toContain(`refresh_token=${CREDS.refreshToken}`);
    expect(s.bearers[0]).toBe('Bearer ory_at_minted-1');
    expect(saved).toHaveLength(1);
    expect(saved[0]?.refreshToken).toBe('ory_rt_rotated-1');
    expect(Number(saved[0]?.accessTokenExpiresAt)).toBeGreaterThan(Date.now());
  });

  test('after Salla refuses a token, the next refresh spends the rotated refresh token', async () => {
    const s = stub([401]);
    const client = salla(s.fetcher, CREDS);
    expect((await client.callTool({ name: 'list_orders', arguments: {} })).isError).toBe(true);
    expect((await client.callTool({ name: 'list_orders', arguments: {} })).isError).toBe(false);
    expect(s.minted()).toBe(2);
    expect(s.mints[1]).toContain('refresh_token=ory_rt_rotated-1');
    expect(s.bearers[1]).toBe('Bearer ory_at_minted-2');
  });

  test('a saved token that is still valid is used without a refresh', async () => {
    const s = stub();
    const cfg = { ...CREDS, accessToken: 'ory_at_saved', accessTokenExpiresAt: String(Date.now() + 86_400_000) };
    await salla(s.fetcher, cfg).callTool({ name: 'list_orders', arguments: {} });
    expect(s.minted()).toBe(0);
    expect(s.bearers[0]).toBe('Bearer ory_at_saved');
  });

  test('a saved token about to expire is refreshed first', async () => {
    const s = stub();
    const cfg = { ...CREDS, accessToken: 'ory_at_saved', accessTokenExpiresAt: String(Date.now() + 60_000) };
    await salla(s.fetcher, cfg).callTool({ name: 'list_orders', arguments: {} });
    expect(s.minted()).toBe(1);
  });

  test('parallel calls share one refresh', async () => {
    const s = stub();
    const source = createSallaTokenSource(CREDS, { fetch: s.fetcher });
    const tokens = await Promise.all([source.token(), source.token(), source.token()]);
    expect(new Set(tokens).size).toBe(1);
    expect(s.minted()).toBe(1);
  });

  test('a refused refresh says to reconnect and does not echo Salla', async () => {
    const s = stub([], 400);
    const result = await salla(s.fetcher, CREDS).callTool({ name: 'list_orders', arguments: {} });
    expect(result.isError).toBe(true);
    const text = JSON.stringify(result.content);
    expect(text).toContain('Reconnect Salla');
    expect(text).not.toContain('echo-me-not');
  });

  test('a pasted token alone still works and never refreshes', async () => {
    const s = stub();
    await salla(s.fetcher, { accessToken: 'ory_at_pasted' }).callTool({ name: 'list_orders', arguments: {} });
    expect(s.minted()).toBe(0);
    expect(s.bearers[0]).toBe('Bearer ory_at_pasted');
  });
});

const box = () => resolveMcpSecretBox({ env: { WA_MCP_CREDENTIAL_KEY: 'c'.repeat(64) } });

describe('saving rotated Salla credentials', () => {

  test('the rotated pair reaches the live config and survives a restart, other secrets kept', async () => {
    const db = new Database(':memory:');
    const store = new McpConnectionStore(db, box());
    const saved = store.upsertConnection({
      name: 'salla-main', presetId: 'salla', transport: 'builtin', authMode: 'none',
      secrets: { connectorConfig: { ...CREDS, accessToken: 'ory_at_old', accessTokenExpiresAt: '1' }, headers: { 'x-keep': 'yes' } },
    });
    const server: McpServerConfig = store.toServerConfig(saved);
    const s = stub();
    await createBuiltinConnectorClient(server, s.fetcher, undefined, { onCredentialsRotated: rotatedCredentialsSaver(server, store) })
      .callTool({ name: 'list_orders', arguments: {} });
    expect(server.connectorConfig?.refreshToken).toBe('ory_rt_rotated-1');

    const reopened = new McpConnectionStore(db, box()).getConnection('salla-main');
    expect(reopened?.secrets.connectorConfig?.refreshToken).toBe('ory_rt_rotated-1');
    expect(reopened?.secrets.connectorConfig?.accessToken).toBe('ory_at_minted-1');
    expect(reopened?.secrets.connectorConfig?.clientSecret).toBe(CREDS.clientSecret);
    expect(reopened?.secrets.headers?.['x-keep']).toBe('yes');
  });

  test('a connection whose secrets cannot be read is left alone', () => {
    const db = new Database(':memory:');
    const created = new McpConnectionStore(db, box()).upsertConnection({
      name: 'salla-x', presetId: 'salla', transport: 'builtin', authMode: 'none', secrets: { connectorConfig: CREDS },
    });
    const wrong = new McpConnectionStore(db, resolveMcpSecretBox({ env: { WA_MCP_CREDENTIAL_KEY: 'd'.repeat(64) } }));
    expect(wrong.mergeConnectorConfig(created.id, { refreshToken: 'ory_rt_new' })).toBe(false);
    expect(new McpConnectionStore(db, box()).getConnection(created.id)?.secrets.connectorConfig?.refreshToken).toBe(CREDS.refreshToken);
  });
});
