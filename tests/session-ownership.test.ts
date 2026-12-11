import { afterEach, describe, expect, it } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync, readFileSync, existsSync, statSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SessionOwnership } from '../src/transport/session-ownership';
import { WhatsAppSocketClient } from '../src/transport/whatsapp-socket';

const roots: string[] = [];
const root = () => { const path = mkdtempSync(join(tmpdir(), 'wa-owner-')); roots.push(path); return path; };
afterEach(() => { for (const path of roots.splice(0)) rmSync(path, { recursive: true, force: true }); });
const transportModule = fileURLToPath(new URL('../src/transport/whatsapp-socket.ts', import.meta.url));
const worker = `
import { SessionOwnership } from '../src/transport/session-ownership';
import { WhatsAppSocketClient } from ${JSON.stringify(transportModule)};
const [sessionDir] = process.argv.slice(1);
let created = 0;
const client = new WhatsAppSocketClient({
  sessionDir,
  versionProvider: async () => ({version:[2,3000,0]}),
  authStateFactory: async () => ({state:{creds:{registered:false}},saveCreds:async()=>{}}),
  socketFactory: () => {
    created++;
    return {ev:{on:()=>{},removeAllListeners:()=>{}},authState:{creds:{registered:false}},
      requestPairingCode:async()=>{throw Error('unexpected pairing')},sendPresenceUpdate:async()=>{},
      sendMessage:async()=>{throw Error('unexpected send')},end:async()=>{}};
  }
});
await client.start();
console.log(JSON.stringify({created,state:client.getState().state,error:client.getState().error}));
for await (const chunk of Bun.stdin.stream()) {
  if (new TextDecoder().decode(chunk).includes('stop')) break;
}
await client.disconnect();
`;

function startWorker(path: string) {
  return Bun.spawn([process.execPath, '-e', worker, path], { stdin: 'pipe', stdout: 'pipe', stderr: 'ignore' });
}
type Worker = ReturnType<typeof startWorker>;
async function result(process: Worker): Promise<{created:number;state:string;error?:string}> {
  const reader = process.stdout.getReader();
  let text = '';
  const timeout = setTimeout(() => { void reader.cancel(); }, 4000);
  try {
    while (!text.includes('\n')) {
      const {value,done} = await reader.read();
      if (done) throw new Error('Worker exited before reporting ownership');
      text += new TextDecoder().decode(value);
    }
    return JSON.parse(text.split('\n')[0] ?? '');
  } finally { clearTimeout(timeout); reader.releaseLock(); }
}
async function stop(process: Worker) {
  process.stdin.write('stop\n');
  await process.stdin.end();
  await process.exited;
}
function syntheticClient(sessionDir: string) {
  return new WhatsAppSocketClient({
    sessionDir,
    versionProvider: async () => ({ version: [2,3000,0] }),
    authStateFactory: async () => ({ state: { creds: { registered:false } }, saveCreds: async () => {} }),
    socketFactory: () => { throw Error('contender reached socket factory'); },
  });
}

describe('G02 exclusive canonical session ownership', () => {
  it('rejects a competing process before socket construction, even through a symlink, while distinct sessions work', async () => {
    const dir = root();
    const session = join(dir,'session');
    const alias = join(dir,'alias');
    mkdirSync(session); symlinkSync(session,alias,'dir');
    const children: Worker[] = [];
    try {
      const owner = startWorker(session); children.push(owner);
      expect((await result(owner)).created).toBe(1);
      const contender = startWorker(alias); children.push(contender);
      const denied = await result(contender);
      expect(denied.created).toBe(0);
      expect(denied.state).toBe('failed');
      expect(denied.error).toContain('Session is already owned');
      const independent = startWorker(join(dir,'other')); children.push(independent);
      expect((await result(independent)).created).toBe(1);
      await stop(owner);
      const successor = startWorker(session); children.push(successor);
      expect((await result(successor)).created).toBe(1);
    } finally { for (const child of children) { if (child.exitCode === null) child.kill(); await child.exited; } }
  }, 15000);

  it('makes an existing owner-controlled session directory private before opening its guard', () => {
    const session = join(root(), 'session');
    mkdirSync(session);
    chmodSync(session, 0o755);
    const owner = SessionOwnership.acquire(session);
    try {
      expect(statSync(session).mode & 0o777).toBe(0o700);
    } finally { owner.release(); }
  });

  it('refuses to purge a nested session while preserving the child guard and credentials', async () => {
    const parent = join(root(), 'parent');
    const child = join(parent, 'child');
    const owner = SessionOwnership.acquire(parent);
    const nested = startWorker(child);
    let contender: Worker | undefined;
    try {
      expect((await result(nested)).created).toBe(1);
      writeFileSync(join(child, 'creds.json'), 'synthetic');
      const guard = join(child, '.wa-session-owner');
      const before = statSync(guard).ino;
      expect(() => owner.clearCredentials()).toThrow();
      expect(readFileSync(join(child, 'creds.json'), 'utf8')).toBe('synthetic');
      expect(statSync(guard).ino).toBe(before);
      contender = startWorker(child);
      expect((await result(contender)).created).toBe(0);
    } finally {
      owner.release();
      for (const childProcess of [nested, contender]) {
        if (childProcess) { if (childProcess.exitCode === null) childProcess.kill(); await childProcess.exited; }
      }
    }
  }, 10000);

  it('preserves the guard inode when clearing credentials, including alternate casing on case-insensitive filesystems', async () => {
    const session = join(root(), 'session');
    mkdirSync(session);
    const uppercase = join(session, '.WA-SESSION-OWNER');
    const lowercase = join(session, '.wa-session-owner');
    mkdirSync(uppercase, { mode: 0o700 });
    // On case-sensitive filesystems the alternate spelling is a separate
    // directory, not the guard. Do not leave an unrelated directory in this
    // successful-cleanup fixture (nested directories are rejected separately).
    const aliasesGuard = existsSync(lowercase);
    if (!aliasesGuard) rmdirSync(uppercase);
    const guard = aliasesGuard ? uppercase : lowercase;
    const owner = SessionOwnership.acquire(session);
    let contender: Worker | undefined;
    try {
      const before = statSync(guard);
      writeFileSync(join(session, 'creds.json'), 'synthetic');
      owner.clearCredentials();
      expect(existsSync(join(session, 'creds.json'))).toBe(false);
      expect(statSync(guard).ino).toBe(before.ino);
      contender = startWorker(session);
      expect((await result(contender)).created).toBe(0);
    } finally {
      owner.release();
      if (contender) { if (contender.exitCode === null) contender.kill(); await contender.exited; }
    }
  }, 10000);

  it('releases the OS-backed lock after an owner is killed without cleanup', async () => {
    const session = join(root(),'session');
    const owner = startWorker(session);
    let successor: Worker | undefined;
    try {
      expect((await result(owner)).created).toBe(1);
      owner.kill('SIGKILL'); await owner.exited;
      successor = startWorker(session);
      expect((await result(successor)).created).toBe(1);
    } finally {
      if (owner.exitCode === null) owner.kill();
      await owner.exited;
      if (successor) { if (successor.exitCode === null) successor.kill(); await successor.exited; }
    }
  }, 10000);

  it('prevents a different client from clearing an owned session even without starting a socket', async () => {
    const session = join(root(),'session');
    mkdirSync(session);
    const credential = join(session,'creds.json');
    writeFileSync(credential,'synthetic');
    const owner = startWorker(session);
    try {
      expect((await result(owner)).created).toBe(1);
      const contender = syntheticClient(session);
      expect(() => contender.clearSession()).toThrow('Session is already owned');
      const deniedCleanup = await contender.disconnect(true).then(() => null, (error: unknown) => error);
      if (!(deniedCleanup instanceof Error)) throw new Error("Expected cleanup rejection");
      expect(deniedCleanup.message).toContain('Session is already owned');
      expect(readFileSync(credential,'utf8')).toBe('synthetic');
    } finally { if (owner.exitCode === null) owner.kill(); await owner.exited; }
  }, 10000);
});
