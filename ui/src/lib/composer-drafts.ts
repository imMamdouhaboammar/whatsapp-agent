/**
 * Per-conversation composer draft stash and synchronous send lock.
 * In-memory only: nothing is persisted server-side, stored in Web Storage, or logged.
 *
 * Adapted from matheusmongarde/zapflow (MIT) @ 4a274683772546f47f3e7fb53f4102e0879cca70
 * (src/lib/rascunhos.ts).
 */

export type ComposerDrafts = ReadonlyMap<string, string>;

export function emptyDrafts(): ComposerDrafts {
  return new Map();
}

export function getDraft(drafts: ComposerDrafts, chatId?: string): string {
  if (!chatId) return '';
  return drafts.get(chatId) ?? '';
}

export function stashDraft(drafts: ComposerDrafts, chatId: string, text: string): ComposerDrafts {
  if (!chatId) return drafts;
  if (text.trim().length === 0) {
    if (!drafts.has(chatId)) return drafts;
    const next = new Map(drafts);
    next.delete(chatId);
    return next;
  }
  if (drafts.get(chatId) === text) return drafts;
  const next = new Map(drafts);
  next.set(chatId, text);
  return next;
}

export function dropDraft(drafts: ComposerDrafts, chatId: string): ComposerDrafts {
  if (!chatId || !drafts.has(chatId)) return drafts;
  const next = new Map(drafts);
  next.delete(chatId);
  return next;
}

/**
 * Clears a chat's stashed draft after a send resolves, including when the operator
 * switched to another chat while the request was in flight. If the operator returned
 * and typed a different draft in the meantime, that newer text is kept.
 */
export function clearDraftAfterSend(
  drafts: ComposerDrafts,
  chatId: string,
  sentText: string,
): ComposerDrafts {
  if (!chatId) return drafts;
  const current = drafts.get(chatId);
  if (current === undefined) return drafts;
  if (current.trim() !== sentText.trim()) return drafts;
  const next = new Map(drafts);
  next.delete(chatId);
  return next;
}

export interface SendLock {
  tryAcquire(key?: string): boolean;
  release(key?: string): void;
  isLocked(key?: string): boolean;
}

const DEFAULT_LOCK_KEY = '__default__';

export function createSendLock(): SendLock {
  const active = new Set<string>();
  return {
    tryAcquire(key = DEFAULT_LOCK_KEY): boolean {
      if (active.has(key)) return false;
      active.add(key);
      return true;
    },
    release(key = DEFAULT_LOCK_KEY): void {
      active.delete(key);
    },
    isLocked(key = DEFAULT_LOCK_KEY): boolean {
      return active.has(key);
    },
  };
}
