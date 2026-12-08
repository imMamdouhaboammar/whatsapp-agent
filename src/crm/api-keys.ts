import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { API_SCOPES, type ApiScope } from './types';

export const API_KEY_PREFIX = 'wa_live_';
const DISPLAY_BODY_CHARS = 8;
const SCRYPT_KEY_BYTES = 32;
const SCRYPT_SALT_BYTES = 16;

export interface GeneratedApiKey {
  plaintext: string;
  hash: string;
  prefix: string;
}

export function generateScopedApiKey(): GeneratedApiKey {
  const body = randomBytes(32).toString('base64url');
  const plaintext = `${API_KEY_PREFIX}${body}`;
  return {
    plaintext,
    hash: hashApiKey(plaintext),
    prefix: `${API_KEY_PREFIX}${body.slice(0, DISPLAY_BODY_CHARS)}`,
  };
}

export function hashApiKey(plaintext: string): string {
  const salt = randomBytes(SCRYPT_SALT_BYTES).toString('hex');
  const derived = scryptSync(plaintext, salt, SCRYPT_KEY_BYTES).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function extractApiKeyPrefix(plaintext: string): string | null {
  if (!looksLikeScopedApiKey(plaintext)) return null;
  return plaintext.slice(0, API_KEY_PREFIX.length + DISPLAY_BODY_CHARS);
}

export function verifyApiKeyHash(plaintext: string, storedHash: string): boolean {
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  const derived = scryptSync(plaintext, salt, SCRYPT_KEY_BYTES);
  const expected = Buffer.from(expectedHex, 'hex');
  if (expected.length === 0 || derived.length !== expected.length) return false;
  return timingSafeEqual(derived, expected);
}

export function looksLikeScopedApiKey(value: string): boolean {
  return value.startsWith(API_KEY_PREFIX) && value.length > API_KEY_PREFIX.length + DISPLAY_BODY_CHARS;
}

export function timingSafeHexEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'hex');
  const bufB = Buffer.from(b, 'hex');
  if (bufA.length === 0 || bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export function isApiScope(value: unknown): value is ApiScope {
  return typeof value === 'string' && (API_SCOPES as readonly string[]).includes(value);
}

export function normalizeApiScopes(input: unknown): ApiScope[] | null {
  if (!Array.isArray(input)) return null;
  const out: ApiScope[] = [];
  for (const item of input) {
    if (!isApiScope(item)) return null;
    if (!out.includes(item)) out.push(item);
  }
  return out;
}

export function hasApiScope(granted: readonly string[], required: ApiScope): boolean {
  return granted.includes(required);
}
