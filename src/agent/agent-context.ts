import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';

export type ActorKind = 'agent' | 'human' | 'system';

export interface AgentExecutionContext {
  brandId: string;
  chatId?: string;
  actorId: string;
  actorKind: ActorKind;
  runId: string;
  sourceMessageId?: string;
}

const contextStorage = new AsyncLocalStorage<AgentExecutionContext>();

export function runWithAgentContext<T>(
  ctx: Omit<AgentExecutionContext, 'runId'> & { runId?: string },
  fn: () => T
): T {
  const fullContext: AgentExecutionContext = {
    ...ctx,
    runId: ctx.runId ?? randomUUID()
  };
  return contextStorage.run(fullContext, fn);
}

export function getAgentContext(): AgentExecutionContext | undefined {
  return contextStorage.getStore();
}

export function requireAgentContext(): AgentExecutionContext {
  const ctx = contextStorage.getStore();
  if (!ctx) {
    throw new Error('No AgentExecutionContext active. Wrap execution in runWithAgentContext().');
  }
  return ctx;
}
