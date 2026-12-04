import { join } from 'node:path';

/**
 * Resolves the active data directory, honoring explicit overrides first,
 * then `DATA_DIR` from the environment, and finally defaulting to `./data`.
 */
export function resolveDataDir(explicit?: string): string {
  if (explicit !== undefined) return explicit;
  const envDir = process.env.DATA_DIR?.trim();
  return envDir || './data';
}

/**
 * Resolves a file or subdirectory path inside the active data directory,
 * preserving `:memory:` for ephemeral test stores.
 */
export function resolveDataPath(subpath: string, explicitDir?: string): string {
  const dir = resolveDataDir(explicitDir);
  return dir === ':memory:' ? ':memory:' : join(dir, subpath);
}
