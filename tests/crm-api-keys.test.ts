import { describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import {
  extractApiKeyPrefix,
  generateScopedApiKey,
  verifyApiKeyHash,
} from '../src/crm/api-keys';
import { CrmStore } from '../src/crm/crm-store';

describe('CRM scoped API key hashing & verification', () => {
  test('uses unique salted scrypt hashes and rejects wrong keys', () => {
    const first = generateScopedApiKey();
    const second = generateScopedApiKey();

    expect(first.hash.startsWith('scrypt$')).toBe(true);
    expect(second.hash.startsWith('scrypt$')).toBe(true);
    expect(first.hash).not.toBe(second.hash);
    expect(extractApiKeyPrefix(first.plaintext)).toBe(first.prefix);
    expect(verifyApiKeyHash(first.plaintext, first.hash)).toBe(true);
    expect(verifyApiKeyHash(`${first.plaintext}x`, first.hash)).toBe(false);
    expect(verifyApiKeyHash(second.plaintext, first.hash)).toBe(false);
  });

  test('verifies active keys by prefix and blocks revoked keys', () => {
    const db = new Database(':memory:');
    const store = new CrmStore(db, 'brand-test');
    const created = store.createApiKey('ops-cli', ['contacts:read']);

    const verified = store.verifyApiKey(created.plaintextKey);
    expect(verified?.id).toBe(created.record.id);
    expect(verified?.scopes).toEqual(['contacts:read']);

    expect(store.verifyApiKey(`${created.plaintextKey}tampered`)).toBeNull();
    expect(store.revokeApiKey(created.record.id)).toBe(true);
    expect(store.verifyApiKey(created.plaintextKey)).toBeNull();
    db.close();
  });
});
