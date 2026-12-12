import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { collectSchemaStatus } from './sqlite/db-status';
import type { SchemaVersion } from './sqlite/migrations';

/**
 * #249: the schema version of every store this build writes, read from a fresh runtime started in
 * a throwaway data directory with no WhatsApp connection. A store opened only on first use is not
 * listed; its own migrations still refuse newer data when it opens.
 */
export async function supportedSchemaVersions(): Promise<SchemaVersion[]> {
  const dataDir = mkdtempSync(join(tmpdir(), 'wa-schema-'));
  try {
    const { createFableWhatsAppAgent } = await import('../index');
    const agent = await createFableWhatsAppAgent({ dataDir, autoConnect: false });
    try {
      agent.burstAccumulator.destroy();
      await agent.shutdown();
    } finally {
      agent.unregisterLifecycle();
    }
    return collectSchemaStatus(dataDir).flatMap((status) => status.stores);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
}
