import { describe, expect, it } from 'bun:test';
import {
  clearDraftAfterSend,
  createSendLock,
  dropDraft,
  emptyDrafts,
  getDraft,
  stashDraft,
} from '../src/lib/composer-drafts';

describe('composer-drafts stash (#922)', () => {
  it('restores the exact typed text per chat after switching away and back', () => {
    let drafts = emptyDrafts();
    drafts = stashDraft(drafts, 'chat-a', '  Hello Alice\nSecond line  ');
    drafts = stashDraft(drafts, 'chat-b', 'Reply to Bob');

    expect(getDraft(drafts, 'chat-a')).toBe('  Hello Alice\nSecond line  ');
    expect(getDraft(drafts, 'chat-b')).toBe('Reply to Bob');
    expect(getDraft(drafts, 'chat-c')).toBe('');
    expect(getDraft(drafts, undefined)).toBe('');
  });

  it('drops whitespace-only drafts and does not stash empty strings', () => {
    let drafts = emptyDrafts();
    drafts = stashDraft(drafts, 'chat-a', '   \t\n  ');
    expect(drafts.has('chat-a')).toBe(false);
    expect(getDraft(drafts, 'chat-a')).toBe('');

    drafts = stashDraft(drafts, 'chat-a', 'real draft');
    expect(drafts.has('chat-a')).toBe(true);

    drafts = stashDraft(drafts, 'chat-a', '  \n ');
    expect(drafts.has('chat-a')).toBe(false);
    expect(getDraft(drafts, 'chat-a')).toBe('');
  });

  it('returns the same map reference on no-op writes to avoid unnecessary copies', () => {
    const initial = emptyDrafts();
    expect(stashDraft(initial, '', 'hello')).toBe(initial);
    expect(stashDraft(initial, 'chat-a', '   ')).toBe(initial);

    const saved = stashDraft(initial, 'chat-a', 'hello');
    expect(saved).not.toBe(initial);
    expect(stashDraft(saved, 'chat-a', 'hello')).toBe(saved);
    expect(dropDraft(saved, 'chat-missing')).toBe(saved);
  });

  it('drops a chat draft explicitly without affecting other chats', () => {
    let drafts = emptyDrafts();
    drafts = stashDraft(drafts, 'chat-a', 'alpha');
    drafts = stashDraft(drafts, 'chat-b', 'beta');
    drafts = dropDraft(drafts, 'chat-a');

    expect(getDraft(drafts, 'chat-a')).toBe('');
    expect(getDraft(drafts, 'chat-b')).toBe('beta');
  });

  it('clears the sent chat draft after send completes even after switching away', () => {
    let drafts = emptyDrafts();
    drafts = stashDraft(drafts, 'chat-a', '  Sent text  ');
    drafts = stashDraft(drafts, 'chat-b', 'Still typing in B');

    drafts = clearDraftAfterSend(drafts, 'chat-a', 'Sent text');
    expect(drafts.has('chat-a')).toBe(false);
    expect(getDraft(drafts, 'chat-a')).toBe('');
    expect(getDraft(drafts, 'chat-b')).toBe('Still typing in B');
  });

  it('preserves a newer draft typed after returning while an earlier send was in flight', () => {
    let drafts = emptyDrafts();
    drafts = stashDraft(drafts, 'chat-a', 'Follow-up message');

    drafts = clearDraftAfterSend(drafts, 'chat-a', 'Original message');
    expect(getDraft(drafts, 'chat-a')).toBe('Follow-up message');
  });

  it('leaves the draft untouched when clearDraftAfterSend targets an absent chat', () => {
    const drafts = stashDraft(emptyDrafts(), 'chat-b', 'beta');
    expect(clearDraftAfterSend(drafts, 'chat-a', 'alpha')).toBe(drafts);
  });
});

describe('createSendLock (#922)', () => {
  it('acquires once synchronously and rejects double-Enter / double-click re-entry', () => {
    const lock = createSendLock();
    expect(lock.isLocked('chat-a')).toBe(false);
    expect(lock.tryAcquire('chat-a')).toBe(true);
    expect(lock.isLocked('chat-a')).toBe(true);
    expect(lock.tryAcquire('chat-a')).toBe(false);

    lock.release('chat-a');
    expect(lock.isLocked('chat-a')).toBe(false);
    expect(lock.tryAcquire('chat-a')).toBe(true);
  });

  it('isolates locks per chat so another chat can send while one send is in flight', () => {
    const lock = createSendLock();
    expect(lock.tryAcquire('chat-a')).toBe(true);
    expect(lock.tryAcquire('chat-b')).toBe(true);
    expect(lock.tryAcquire('chat-a')).toBe(false);
    expect(lock.isLocked('chat-b')).toBe(true);

    lock.release('chat-a');
    expect(lock.isLocked('chat-a')).toBe(false);
    expect(lock.isLocked('chat-b')).toBe(true);
  });

  it('defaults to a shared key when omitted', () => {
    const lock = createSendLock();
    expect(lock.tryAcquire()).toBe(true);
    expect(lock.tryAcquire()).toBe(false);
    expect(lock.isLocked()).toBe(true);
    lock.release();
    expect(lock.isLocked()).toBe(false);
  });
});
