import type { createFableWhatsAppAgent } from '../../src/index';

// Fixtures use synthetic inbound messages. Do not drain queued work into a live provider.
export async function closeTestRuntime(agent: Awaited<ReturnType<typeof createFableWhatsAppAgent>>): Promise<void> {
  agent.burstAccumulator.destroy();
  try {
    await agent.shutdown();
  } finally {
    agent.unregisterLifecycle();
  }
}
