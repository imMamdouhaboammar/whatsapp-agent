/**
 * Smart L2 Redis Cache Adapter (Native Bun RedisClient)
 *
 * Automatically connects when REDIS_URL is configured (e.g., in Docker Compose).
 * Fails open to the local in-memory SemanticMemoryCache if REDIS_URL is unset
 * or if Redis is temporarily unreachable, ensuring zero-config local runs.
 */

import { createHash } from 'node:crypto';
import * as bunRuntime from 'bun';

export interface RedisCacheOptions {
  url?: string;
  keyPrefix?: string;
  defaultTtlSeconds?: number;
}

interface BunRedisLike {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ...args: Array<string | number>): Promise<unknown>;
  ping(): Promise<string>;
  close(): void;
}

type BunRedisConstructor = new (
  url: string,
  options?: { connectionTimeout?: number; autoReconnect?: boolean; maxRetries?: number }
) => BunRedisLike;

function isRedisConstructor(candidate: unknown): candidate is BunRedisConstructor {
  return typeof candidate === 'function';
}

function resolveRedisConstructor(): BunRedisConstructor | undefined {
  const candidate: unknown = Reflect.get(bunRuntime, 'RedisClient');
  return isRedisConstructor(candidate) ? candidate : undefined;
}

export class RedisMemoryCache {
  private readonly url: string | undefined;
  private readonly keyPrefix: string;
  private readonly defaultTtlSeconds: number;
  private client: BunRedisLike | null = null;
  private disabledUntil = 0;
  private consecutiveFailures = 0;

  constructor(options: RedisCacheOptions = {}) {
    const rawUrl = (options.url ?? process.env.REDIS_URL ?? '').trim();
    this.url = rawUrl || undefined;
    this.keyPrefix = options.keyPrefix ?? 'wa:mem:';
    this.defaultTtlSeconds = Math.max(60, options.defaultTtlSeconds ?? 1800);
  }

  get isConfigured(): boolean {
    return this.url !== undefined;
  }

  private getClient(): BunRedisLike | null {
    if (!this.url) return null;
    if (Date.now() < this.disabledUntil) return null;
    if (!this.client) {
      const RedisCtor = resolveRedisConstructor();
      if (!RedisCtor) return null;
      this.client = new RedisCtor(this.url, {
        connectionTimeout: 2000,
        autoReconnect: true,
        maxRetries: 2,
      });
    }
    return this.client;
  }

  private formatKey(rawKey: string): string {
    const digest = createHash('sha256').update(rawKey).digest('hex').slice(0, 32);
    return `${this.keyPrefix}${digest}`;
  }

  private recordFailure(): void {
    this.consecutiveFailures++;
    // Exponential backoff with full jitter (cap 30s) so Redis outages never stall the agent
    const baseMs = Math.min(30_000, 500 * Math.pow(2, Math.min(6, this.consecutiveFailures)));
    const jitterMs = Math.floor(Math.random() * baseMs);
    this.disabledUntil = Date.now() + jitterMs;
  }

  private recordSuccess(): void {
    this.consecutiveFailures = 0;
    this.disabledUntil = 0;
  }

  async getJson(rawKey: string): Promise<unknown> {
    const client = this.getClient();
    if (!client) return undefined;
    try {
      const value = await client.get(this.formatKey(rawKey));
      this.recordSuccess();
      if (!value) return undefined;
      return JSON.parse(value);
    } catch {
      this.recordFailure();
      return undefined;
    }
  }

  async setJson(rawKey: string, value: unknown, ttlSeconds = this.defaultTtlSeconds): Promise<boolean> {
    const client = this.getClient();
    if (!client) return false;
    try {
      const key = this.formatKey(rawKey);
      const payload = JSON.stringify(value);
      await client.set(key, payload, 'EX', Math.max(1, Math.floor(ttlSeconds)));
      this.recordSuccess();
      return true;
    } catch {
      this.recordFailure();
      return false;
    }
  }

  async ping(): Promise<boolean> {
    const client = this.getClient();
    if (!client) return false;
    try {
      const pong = await client.ping();
      this.recordSuccess();
      return pong === 'PONG';
    } catch {
      this.recordFailure();
      return false;
    }
  }

  close(): void {
    if (this.client) {
      try {
        this.client.close();
      } catch {
        // Ignore teardown errors
      }
      this.client = null;
    }
  }
}
