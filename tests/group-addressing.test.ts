import { describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { WAMessage } from '@whiskeysockets/baileys';
import { FakeSocketEvents } from './fixtures/fake-socket-events';
import { WhatsAppSocketClient, type WhatsAppSocketPort } from '../src/transport/whatsapp-socket';
import type { ChatMessage } from '../src/domain/types';

// #292: the transport says whether a group message mentions the connected number or replies to it.
const OWN = '201000000000:5@s.whatsapp.net';
const OWN_LID = '123456789012345:5@lid';
const GROUP = '120363000000000001@g.us';
const MEMBER = '201000000001@s.whatsapp.net';
const creds = { registered: true, me: { id: OWN } };

class FakeSocket implements WhatsAppSocketPort {
  readonly ev = new FakeSocketEvents();
  user: { id: string; lid?: string; name: string };
  signalRepository = {
    lidMapping: {
      getPNForLID: async () => null,
      getLIDForPN: async (pn: string) => (pn.startsWith('201000000000') ? OWN_LID : null),
    },
  };
  constructor(withLid: boolean) {
    this.user = withLid ? { id: OWN, lid: OWN_LID, name: 'Shop' } : { id: OWN, name: 'Shop' };
  }
  readonly authState = { creds };
  async sendMessage(): Promise<WAMessage> { return { key: { id: 'out' }, message: { conversation: 'x' } }; }
  async requestPairingCode(): Promise<string> { throw new Error('Unexpected pairing request'); }
  async sendPresenceUpdate() {}
  async end() {}
}

async function receive(contextInfo: Record<string, unknown>, withLid = true): Promise<ChatMessage | undefined> {
  const received: ChatMessage[] = [];
  const sessionDir = mkdtempSync(join(tmpdir(), 'wa-group-'));
  const sockets: FakeSocket[] = [];
  const client = new WhatsAppSocketClient({
    sessionDir,
    socketFactory: () => { const sock = new FakeSocket(withLid); sockets.push(sock); return sock; },
    authStateFactory: async () => ({ state: { creds, keys: { get: async () => ({}) } }, saveCreds: async () => {} }),
    versionProvider: async () => ({ version: [2, 3000, 0] }),
    reconnectDelays: { baseMs: 5, maxMs: 20 },
    onMessage: (message) => { received.push(message); },
  });
  try {
    await client.start();
    const sock = sockets[0];
    if (!sock) throw new Error('Expected socket');
    await sock.ev.emit('connection.update', { connection: 'open' });
    await sock.ev.emit('messages.upsert', {
      type: 'notify',
      messages: [{
        key: { id: `in-${crypto.randomUUID()}`, remoteJid: GROUP, participant: MEMBER, fromMe: false },
        message: { extendedTextMessage: { text: 'price please', contextInfo } },
        messageTimestamp: Math.floor(Date.now() / 1000),
      }],
    });
    await new Promise((resolve) => setTimeout(resolve, 5));
    return received[0];
  } finally {
    await client.disconnect();
    rmSync(sessionDir, { recursive: true, force: true });
  }
}

describe('group addressing from the WhatsApp transport (#292)', () => {
  it('marks a mention of the connected number, by phone or by its linked id', async () => {
    expect((await receive({ mentionedJid: ['201000000000@s.whatsapp.net'] }))?.mentionsMe).toBe(true);
    expect((await receive({ mentionedJid: ['123456789012345@lid'] }))?.mentionsMe).toBe(true);
    expect((await receive({ mentionedJid: [MEMBER] }))?.mentionsMe).toBeFalsy();
  });

  it('finds the connected number\'s linked id when the session does not carry it', async () => {
    expect((await receive({ mentionedJid: ['123456789012345@lid'] }, false))?.mentionsMe).toBe(true);
    const quote = { stanzaId: 'q1', quotedMessage: { conversation: 'we open at 9' }, participant: '123456789012345@lid' };
    expect((await receive(quote, false))?.quotesMe).toBe(true);
  });

  it('marks a reply to one of the connected number\'s messages', async () => {
    const quote = { stanzaId: 'q1', quotedMessage: { conversation: 'we open at 9' } };
    expect((await receive({ ...quote, participant: '201000000000@s.whatsapp.net' }))?.quotesMe).toBe(true);
    expect((await receive({ ...quote, participant: MEMBER }))?.quotesMe).toBeFalsy();
  });
});
