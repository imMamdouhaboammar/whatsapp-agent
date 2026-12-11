import { GeminiClient } from './gemini-client';

/**
 * Model credential modes. `vertex` authenticates only through gcloud/ADC,
 * `api_key` only through GEMINI_API_KEY (the Docker contract), and `auto`
 * tries gcloud first and falls back to the key.
 */
export type GeminiProvider = 'vertex' | 'api_key' | 'auto';

const PROVIDERS: readonly GeminiProvider[] = ['vertex', 'api_key', 'auto'];

export interface GeminiProviderConfig {
  provider: GeminiProvider;
}

function isGeminiProvider(value: string): value is GeminiProvider {
  return (PROVIDERS as readonly string[]).includes(value);
}

type ProviderEnv = Record<string, string | undefined>;

/**
 * Single source of truth for which model credential the runtime uses, shared by
 * the server, the CLI (including `doctor`) and the MCP entry point so they can never disagree.
 * An unset GEMINI_PROVIDER keeps the documented local default (`vertex`).
 */
export function resolveGeminiProviderConfig(env: ProviderEnv = process.env): GeminiProviderConfig {
  const raw = env.GEMINI_PROVIDER?.trim().toLowerCase() || 'vertex';
  if (!isGeminiProvider(raw)) {
    throw new Error(`GEMINI_PROVIDER must be one of ${PROVIDERS.join(', ')} (got "${env.GEMINI_PROVIDER}").`);
  }
  const provider = raw;
  if (provider === 'api_key' && !env.GEMINI_API_KEY?.trim()) {
    throw new Error('GEMINI_PROVIDER=api_key requires GEMINI_API_KEY to be set.');
  }
  return { provider };
}

export function createGeminiClient(env: ProviderEnv = process.env): GeminiClient {
  const { provider } = resolveGeminiProviderConfig(env);
  return new GeminiClient({ provider, apiKey: env.GEMINI_API_KEY?.trim() || undefined });
}
