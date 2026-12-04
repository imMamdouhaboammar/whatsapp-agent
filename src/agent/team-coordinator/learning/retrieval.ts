import type { MemoryRecord } from './contracts';
import type { ExecutiveMemoryRepository } from './repository';

export class ScopedMemoryRetriever {
  private readonly repo: ExecutiveMemoryRepository;
  private readonly cache = new Map<string, MemoryRecord[]>();

  constructor(repo: ExecutiveMemoryRepository) {
    this.repo = repo;
  }

  retrieve(input: { workspaceId: string; projectId: string; maxItems: number }): readonly MemoryRecord[] {
    const key = `${input.workspaceId}:${input.projectId}`;
    const cached = this.cache.get(key);
    if (cached) {
      return cached.slice(0, input.maxItems);
    }
    const items = this.repo.listActive({
      workspaceId: input.workspaceId,
      projectId: input.projectId,
      limit: input.maxItems,
    });
    this.cache.set(key, items);
    return items;
  }

  invalidateScope(workspaceId: string, projectId: string): void {
    this.cache.delete(`${workspaceId}:${projectId}`);
  }
}
