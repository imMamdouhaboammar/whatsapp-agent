import { afterEach, describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MemoryStore } from '../src/domain/memory-store';
import { FollowUpStore } from '../src/agent/follow-ups';
import { createBackup, restoreBackup, verifyBackup } from '../src/persistence/backup';
import { DATA_DIRECTORIES, dataFilePath } from '../src/persistence/sqlite/data-files';
import { collectSchemaStatus } from '../src/persistence/sqlite/db-status';
import { SessionOwnership } from '../src/transport/session-ownership';
import { supportedSchemaVersions } from '../src/persistence/supported-versions';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function scratch(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

const CHAT = '201000000001@s.whatsapp.net';

/** A data directory with chats, a draft, a follow-up, learned rules and a paired session. */
function seed(dataDir: string): void {
  const memory = new MemoryStore({ dataDir });
  for (let index = 0; index < 5; index += 1) {
    memory.addMessage({ id: `m${index}`, chatId: CHAT, sender: CHAT, text: `رسالة ${index}`, timestamp: 1_700_000_000_000 + index, isFromMe: false, type: 'text' });
  }
  memory.saveDraft({
    id: 'draft-1', chatId: CHAT, incomingMessageId: 'm4', incomingText: 'رسالة 4', proposedReply: 'أهلا بيك',
    confidence: 0.9, reasoning: 'test', status: 'pending', createdAt: 1_700_000_000_100
  });
  memory.close();
  const followups = new FollowUpStore({ dbPath: dataFilePath('followups', dataDir) });
  followups.optOut('brand-a', 'contact-a');
  followups.close();
  const session = join(dataDir, DATA_DIRECTORIES.session.dir);
  mkdirSync(session, { recursive: true });
  writeFileSync(join(session, 'creds.json'), '{"me":{"id":"201000000002"}}');
  mkdirSync(join(session, '.wa-session-owner'), { recursive: true, mode: 0o700 });
  writeFileSync(join(session, '.wa-session-owner', 'lease.sqlite'), 'lease');
  mkdirSync(join(dataDir, DATA_DIRECTORIES.learning.dir), { recursive: true });
  writeFileSync(join(dataDir, DATA_DIRECTORIES.learning.dir, 'workbook.md'), '- قاعدة');
}

function supported(dataDir: string) {
  return collectSchemaStatus(dataDir).flatMap((status) => status.stores);
}

describe('backup and restore (#249)', () => {
  it('backs up every registered file and the session, then restores them into a clean directory', () => {
    const source = scratch('backup-src-');
    seed(source);
    const archive = join(scratch('backup-out-'), 'archive');
    const manifest = createBackup({ dataDir: source, outDir: archive, appVersion: '1.10.0', now: 1_700_000_000_000 });

    expect(manifest.includesSession).toBe(true);
    const paths = manifest.entries.map((entry) => entry.path);
    expect(paths).toContain('data/fable_whatsapp.db');
    expect(paths).toContain('data/agent-followups.sqlite');
    expect(paths).toContain('data/session/creds.json');
    expect(paths).toContain('data/learning/workbook.md');
    expect(paths.some((path) => path.includes('.wa-session-owner'))).toBe(false);
    expect(manifest.entries.find((entry) => entry.path === 'data/fable_whatsapp.db')?.stores?.length).toBeGreaterThan(0);

    const target = scratch('backup-dst-');
    restoreBackup({ archiveDir: archive, dataDir: target, supportedVersions: supported(source) });

    const memory = new MemoryStore({ dataDir: target });
    expect(memory.getMessages(CHAT, 50)).toHaveLength(5);
    expect(memory.getPendingDrafts(CHAT).map((draft) => draft.id)).toEqual(['draft-1']);
    memory.close();
    const followups = new FollowUpStore({ dbPath: dataFilePath('followups', target) });
    expect(followups.isOptedOut('brand-a', 'contact-a')).toBe(true);
    followups.close();
    expect(readFileSync(join(target, 'session', 'creds.json'), 'utf8')).toContain('201000000002');
    expect(readFileSync(join(target, 'learning', 'workbook.md'), 'utf8')).toBe('- قاعدة');
  });

  it('takes a consistent snapshot while another connection is writing', () => {
    const source = scratch('backup-live-');
    seed(source);
    const writer = new Database(join(source, 'fable_whatsapp.db'));
    writer.run('PRAGMA journal_mode = WAL');
    writer.run('BEGIN IMMEDIATE');
    writer.run("INSERT INTO messages (id, chat_id, sender, text, timestamp, is_from_me, type) VALUES ('uncommitted', ?, ?, 'x', 1, 0, 'text')", [CHAT, CHAT]);
    const archive = join(scratch('backup-live-out-'), 'archive');
    createBackup({ dataDir: source, outDir: archive, appVersion: '1.10.0' });
    writer.run('COMMIT');
    writer.close();

    const snapshot = new Database(join(archive, 'data', 'fable_whatsapp.db'), { readonly: true });
    expect(snapshot.query("SELECT COUNT(*) AS n FROM messages WHERE id = 'uncommitted'").get()).toEqual({ n: 0 });
    expect(snapshot.query('SELECT COUNT(*) AS n FROM messages').get()).toEqual({ n: 5 });
    snapshot.close();
  });

  it('leaves the session out on request and keeps credentials private', () => {
    const source = scratch('backup-nosession-');
    seed(source);
    const archive = join(scratch('backup-nosession-out-'), 'archive');
    const manifest = createBackup({ dataDir: source, outDir: archive, appVersion: '1.10.0', includeSession: false });
    expect(manifest.includesSession).toBe(false);
    expect(manifest.entries.some((entry) => entry.path.startsWith('data/session/'))).toBe(false);

    const withSession = join(scratch('backup-mode-'), 'archive');
    createBackup({ dataDir: source, outDir: withSession, appVersion: '1.10.0' });
    expect(statSync(withSession).mode & 0o777).toBe(0o700);
    expect(statSync(join(withSession, 'data', 'session', 'creds.json')).mode & 0o777).toBe(0o600);
  });

  it('refuses an archive whose files changed after the backup', () => {
    const source = scratch('backup-tamper-');
    seed(source);
    const archive = join(scratch('backup-tamper-out-'), 'archive');
    createBackup({ dataDir: source, outDir: archive, appVersion: '1.10.0' });
    writeFileSync(join(archive, 'data', 'learning', 'workbook.md'), '- قاعدة مختلفة');
    expect(() => verifyBackup(archive)).toThrow(/checksum/i);
    expect(() => restoreBackup({ archiveDir: archive, dataDir: scratch('backup-tamper-dst-'), supportedVersions: supported(source) })).toThrow(/checksum/i);
  });

  it('refuses an archive from a newer schema version', () => {
    const source = scratch('backup-newer-');
    seed(source);
    const archive = join(scratch('backup-newer-out-'), 'archive');
    createBackup({ dataDir: source, outDir: archive, appVersion: '1.10.0' });
    const older = supported(source).map(({ store, version }) => ({ store, version: store === 'followups' ? version - 1 : version }));
    const target = scratch('backup-newer-dst-');
    expect(() => restoreBackup({ archiveDir: archive, dataDir: target, supportedVersions: older })).toThrow(/followups.*newer/i);
    expect(existsSync(join(target, 'fable_whatsapp.db'))).toBe(false);
  });

  it('refuses to restore over existing data', () => {
    const source = scratch('backup-occupied-');
    seed(source);
    const archive = join(scratch('backup-occupied-out-'), 'archive');
    createBackup({ dataDir: source, outDir: archive, appVersion: '1.10.0' });
    expect(() => restoreBackup({ archiveDir: archive, dataDir: source, supportedVersions: supported(source) })).toThrow(/not empty/i);
  });

  it('refuses to restore while a running agent owns the session', () => {
    const source = scratch('backup-owned-');
    seed(source);
    const archive = join(scratch('backup-owned-out-'), 'archive');
    createBackup({ dataDir: source, outDir: archive, appVersion: '1.10.0' });
    const target = scratch('backup-owned-dst-');
    const owner = SessionOwnership.acquire(join(target, 'session'));
    try {
      expect(() => restoreBackup({ archiveDir: archive, dataDir: target, supportedVersions: supported(source) })).toThrow(/already owned/i);
    } finally {
      owner.release();
    }
  });

  it('refuses an archive entry that points outside the data directory', () => {
    const source = scratch('backup-escape-');
    seed(source);
    const archive = join(scratch('backup-escape-out-'), 'archive');
    createBackup({ dataDir: source, outDir: archive, appVersion: '1.10.0' });
    const manifestPath = join(archive, 'manifest.json');
    const manifest: unknown = JSON.parse(readFileSync(manifestPath, 'utf8'));
    if (typeof manifest !== 'object' || manifest === null) throw new Error('manifest is not an object');
    const entries: unknown = Reflect.get(manifest, 'entries');
    const first: unknown = Array.isArray(entries) ? entries[0] : undefined;
    if (typeof first !== 'object' || first === null) throw new Error('manifest has no entries');
    Reflect.set(first, 'path', 'data/../../escaped.db');
    writeFileSync(manifestPath, JSON.stringify(manifest));
    expect(() => verifyBackup(archive)).toThrow(/outside/i);
  });

  it('refuses to write into an archive folder that already has files', () => {
    const source = scratch('backup-exists-');
    seed(source);
    const archive = scratch('backup-exists-out-');
    writeFileSync(join(archive, 'old.txt'), 'x');
    expect(() => createBackup({ dataDir: source, outDir: archive, appVersion: '1.10.0' })).toThrow(/not empty/i);
  });
});

describe('the schema versions this build writes (#249)', () => {
  it('come from a fresh runtime, so restore can refuse a newer archive', async () => {
    const versions = await supportedSchemaVersions();
    const stores = new Map(versions.map(({ store, version }) => [store, version]));
    expect(stores.get('memory.core')).toBeGreaterThanOrEqual(1);
    expect(stores.get('followups')).toBeGreaterThanOrEqual(1);
  });
});
