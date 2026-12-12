import { describe, expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import { MetaCloudApi, MetaCloudNotSentError, type MetaCloudApiConfig } from '../src/transport/meta-cloud-api';

// #259 (WA-AUDIT-18) part 2: Meta Cloud sends voice replies by media ID and reactions.
const phoneNumberId = '12345098765';
const recipient = '201112223333';
const chatId = `${recipient}@s.whatsapp.net`;
const config: MetaCloudApiConfig = {
  graphVersion: 'v24.0',
  phoneNumberId,
  businessAccountId: '98765432101',
  accessToken: ['test', 'cloud', 'access'].join('-'),
  appSecret: ['test', 'webhook', 'secret'].join('-'),
  webhookVerifyToken: ['test', 'verify', 'code'].join('-')
};
const fixedNow = 1_785_000_000_000;
const recentInbound = fixedNow - 60_000;
const uploadUrl = `https://graph.facebook.com/${config.graphVersion}/${phoneNumberId}/media`;
const messagesUrl = `https://graph.facebook.com/${config.graphVersion}/${phoneNumberId}/messages`;
const customerMessage = 'wamid.HBgMMjAxMTEyMjIzMzMzFQIAEhgUM0E1QkM2REQ3RTg5RkEwQjFDMkQA';
const voice = Buffer.from('OggS fake opus page');

interface Call { url: string; init: RequestInit | undefined }

function fakeGraph(options: { upload?: () => Response } = {}) {
  const calls: Call[] = [];
  const fetcher = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = input instanceof Request ? input.url : input.toString();
    calls.push({ url, init });
    if (url === uploadUrl) return options.upload?.() ?? Response.json({ id: '987654321012345' });
    if (url === messagesUrl) return Response.json({ messages: [{ id: 'wamid.SENTREPLY1' }] });
    return new Response('not found', { status: 404 });
  };
  const api = new MetaCloudApi({ config, fetch: fetcher, now: () => fixedNow });
  return { api, calls };
}

function jsonBody(call: Call | undefined): Record<string, unknown> {
  const raw = call?.init?.body;
  if (typeof raw !== 'string') throw new Error('expected a JSON request body');
  const parsed: unknown = JSON.parse(raw);
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('expected a JSON object');
  return Object.fromEntries(Object.entries(parsed));
}

describe('Meta Cloud outbound voice notes (#259)', () => {
  test('uploads OGG audio, then sends it by media ID as a reply', async () => {
    const { api, calls } = fakeGraph();
    const sent = await api.sendVoiceNote({
      to: chatId, audio: voice, replyToMessageId: customerMessage, lastInboundAtMs: recentInbound
    });
    expect(sent).toEqual({ messageId: 'wamid.SENTREPLY1' });
    expect(calls.map((call) => call.url)).toEqual([uploadUrl, messagesUrl]);

    const form = calls[0]?.init?.body;
    expect(form).toBeInstanceOf(FormData);
    if (!(form instanceof FormData)) throw new Error('upload body is not multipart');
    expect(form.get('messaging_product')).toBe('whatsapp');
    expect(form.get('type')).toBe('audio/ogg');
    const file = form.get('file');
    expect(file).toBeInstanceOf(Blob);
    if (!(file instanceof Blob)) throw new Error('upload has no file part');
    expect(file.type).toBe('audio/ogg');
    expect(Buffer.from(await file.arrayBuffer()).equals(voice)).toBe(true);

    expect(jsonBody(calls[1])).toEqual({
      messaging_product: 'whatsapp', to: recipient, type: 'audio',
      audio: { id: '987654321012345' },
      context: { message_id: customerMessage }
    });
  });

  test('drops a reply context that is not a Meta message ID instead of failing the send', async () => {
    const { api, calls } = fakeGraph();
    await api.sendVoiceNote({ to: chatId, audio: voice, replyToMessageId: 'fused-local-key', lastInboundAtMs: recentInbound });
    expect(jsonBody(calls[1]).context).toBeUndefined();
  });

  test('a failed upload is reported as not sent and never reaches the messages endpoint', async () => {
    const { api, calls } = fakeGraph({ upload: () => new Response('boom', { status: 500 }) });
    await rejects(
      api.sendVoiceNote({ to: chatId, audio: voice, lastInboundAtMs: recentInbound }),
      (error: unknown) => error instanceof MetaCloudNotSentError && error.code === 'WHATSAPP_NOT_SENT'
    );
    expect(calls.map((call) => call.url)).toEqual([uploadUrl]);
  });

  test('an upload answer without a numeric media ID is not sent', async () => {
    const { api, calls } = fakeGraph({ upload: () => Response.json({ id: '../../me' }) });
    await rejects(api.sendVoiceNote({ to: chatId, audio: voice, lastInboundAtMs: recentInbound }), MetaCloudNotSentError);
    expect(calls).toHaveLength(1);
  });

  test('outside the 24-hour window, empty audio or an unsupported type, nothing is uploaded', async () => {
    const { api, calls } = fakeGraph();
    await rejects(api.sendVoiceNote({ to: chatId, audio: voice, lastInboundAtMs: fixedNow - 25 * 3_600_000 }), MetaCloudNotSentError);
    await rejects(api.sendVoiceNote({ to: chatId, audio: Buffer.alloc(0), lastInboundAtMs: recentInbound }), MetaCloudNotSentError);
    await rejects(api.sendVoiceNote({ to: chatId, audio: voice, mimeType: 'video/mp4', lastInboundAtMs: recentInbound }), MetaCloudNotSentError);
    await rejects(
      api.sendVoiceNote({ to: chatId, audio: Buffer.alloc(16 * 1024 * 1024 + 1), lastInboundAtMs: recentInbound }),
      MetaCloudNotSentError
    );
    expect(calls).toHaveLength(0);
  });

  test('the access token is never part of an error message', async () => {
    const { api } = fakeGraph({ upload: () => new Response(config.accessToken, { status: 401 }) });
    await rejects(
      api.sendVoiceNote({ to: chatId, audio: voice, lastInboundAtMs: recentInbound }),
      (error: unknown) => error instanceof Error && !error.message.includes(config.accessToken)
    );
  });
});

describe('Meta Cloud reactions (#259)', () => {
  test('sends a reaction message on the customer message', async () => {
    const { api, calls } = fakeGraph();
    const sent = await api.sendReaction({ to: chatId, messageId: customerMessage, emoji: '👍', lastInboundAtMs: recentInbound });
    expect(sent.messageId).toBe('wamid.SENTREPLY1');
    expect(calls.map((call) => call.url)).toEqual([messagesUrl]);
    expect(jsonBody(calls[0])).toEqual({
      messaging_product: 'whatsapp', to: recipient, type: 'reaction',
      reaction: { message_id: customerMessage, emoji: '👍' }
    });
  });

  test('accepts multi-code-point emoji and an empty emoji that removes a reaction', async () => {
    const { api, calls } = fakeGraph();
    await api.sendReaction({ to: chatId, messageId: customerMessage, emoji: '👍🏽', lastInboundAtMs: recentInbound });
    await api.sendReaction({ to: chatId, messageId: customerMessage, emoji: '', lastInboundAtMs: recentInbound });
    expect(calls).toHaveLength(2);
  });

  test('rejects a non-Meta message ID, text instead of an emoji, or an expired window before any call', async () => {
    const { api, calls } = fakeGraph();
    await rejects(api.sendReaction({ to: chatId, messageId: 'local-1', emoji: '👍', lastInboundAtMs: recentInbound }), MetaCloudNotSentError);
    await rejects(api.sendReaction({ to: chatId, messageId: customerMessage, emoji: 'thanks a lot', lastInboundAtMs: recentInbound }), MetaCloudNotSentError);
    await rejects(api.sendReaction({ to: chatId, messageId: customerMessage, emoji: '👍', lastInboundAtMs: 0 }), MetaCloudNotSentError);
    expect(calls).toHaveLength(0);
  });
});

describe('Meta Cloud runtime reactions (#259)', () => {
  test('the dashboard reaction route sends through Meta when the runtime uses meta-cloud', async () => {
    const { createFableWhatsAppAgent } = await import('../src/index');
    const { closeTestRuntime } = await import('./helpers/close-test-runtime');
    const { createHmac } = await import('node:crypto');
    const graphCalls: Call[] = [];
    const fetcher = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const url = input instanceof Request ? input.url : input.toString();
      graphCalls.push({ url, init });
      return Response.json({ messages: [{ id: 'wamid.REACTIONSENT' }] });
    };
    const agent = await createFableWhatsAppAgent({
      dataDir: ':memory:',
      autoConnect: false,
      capabilityAutopilotBrandId: 'store',
      transport: 'meta-cloud',
      metaCloud: { config, fetch: fetcher }
    });
    try {
      const body = JSON.stringify({
        object: 'whatsapp_business_account',
        entry: [{ id: config.businessAccountId, changes: [{ field: 'messages', value: {
          metadata: { phone_number_id: phoneNumberId },
          messages: [{ id: customerMessage, from: recipient, timestamp: String(Math.floor(Date.now() / 1000)),
            type: 'text', text: { body: 'hello' } }]
        } }] }]
      });
      const signature = 'sha256=' + createHmac('sha256', config.appSecret).update(body).digest('hex');
      const inbound = await agent.app.request('/webhooks/meta', {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': signature }, body
      });
      expect(inbound.status).toBe(200);
      graphCalls.length = 0;

      const response = await agent.app.request(`/api/chats/${encodeURIComponent(chatId)}/reaction`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ messageId: customerMessage, emoji: '❤️' })
      });
      expect(response.status).toBe(200);
      const reactionCall = graphCalls.find((call) => call.url === messagesUrl);
      expect(jsonBody(reactionCall)).toMatchObject({
        type: 'reaction', to: recipient, reaction: { message_id: customerMessage, emoji: '❤️' }
      });
      // #329: the dashboard reaction is a ledgered send, recorded only after Meta accepted it.
      const intent = agent.memoryStore.getSendLedger().recentNetworkStarts(chatId, 0).map((entry) => entry.intent).find((entry) => entry.actionKind === 'reaction');
      expect(intent).toMatchObject({ sourceKind: 'ui', state: 'accepted', text: '❤️', replyToMessageId: customerMessage });
      expect(agent.memoryStore.getMessage(chatId, customerMessage)?.reactions).toEqual(['❤️']);

      graphCalls.length = 0;
      const retried = await agent.app.request(`/api/chats/${encodeURIComponent(chatId)}/reaction`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ messageId: customerMessage, emoji: '❤️', clientMutationId: 'tap-1' })
      });
      const again = await agent.app.request(`/api/chats/${encodeURIComponent(chatId)}/reaction`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ messageId: customerMessage, emoji: '❤️', clientMutationId: 'tap-1' })
      });
      expect([retried.status, again.status]).toEqual([200, 200]);
      expect(graphCalls.filter((call) => call.url === messagesUrl)).toHaveLength(1);

      const invalid = await agent.app.request(`/api/chats/${encodeURIComponent(chatId)}/reaction`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ messageId: customerMessage, emoji: 'thanks a lot' })
      });
      expect(invalid.status).toBe(400);
    } finally {
      await closeTestRuntime(agent);
    }
  });
});
