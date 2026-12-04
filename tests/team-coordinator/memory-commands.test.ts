import { afterEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { ExecutiveMemoryRepository } from '../../src/agent/team-coordinator/learning/repository';
import { MemoryCurator } from '../../src/agent/team-coordinator/learning/curator';
import { ScopedMemoryRetriever } from '../../src/agent/team-coordinator/learning/retrieval';

const openDbs: Database[] = [];
afterEach(() => {
  while (openDbs.length > 0) openDbs.pop()?.close();
});

const workspaceId = '20000000-0000-4000-8000-000000000001';
const projectA = '20000000-0000-4000-8000-000000000002';

describe('memory commands, invalidation & tombstones (TC22)', () => {
  test('revoking memory creates tombstone, invalidates retrieval cache, and prevents resurrection', () => {
    const db = new Database(':memory:');
    openDbs.push(db);
    const repo = new ExecutiveMemoryRepository(db, { now: () => Date.UTC(2026, 11, 4, 12, 0) });
    const curator = new MemoryCurator(repo);
    const retriever = new ScopedMemoryRetriever(repo);

    const candidate = curator.proposeCandidate({
      workspaceId,
      projectId: projectA,
      kind: 'preference',
      normalizedKey: 'digest.length',
      content: 'Keep digests short',
      sourceEventIds: ['evt-10'],
    });
    const mem = curator.approveCandidate({
      workspaceId,
      candidateId: candidate.candidateId,
      authorPrincipalId: 'owner-1',
    });

    expect(retriever.retrieve({ workspaceId, projectId: projectA, maxItems: 10 })).toHaveLength(1);

    curator.forgetMemory({ workspaceId, memoryId: mem.memoryId, expectedRevision: mem.revision, actorId: 'owner-1' });
    retriever.invalidateScope(workspaceId, projectA);
    expect(retriever.retrieve({ workspaceId, projectId: projectA, maxItems: 10 })).toHaveLength(0);

    // Re-proposing the same source event ID after tombstone is blocked
    expect(() =>
      curator.proposeCandidate({
        workspaceId,
        projectId: projectA,
        kind: 'preference',
        normalizedKey: 'digest.length',
        content: 'Keep digests short',
        sourceEventIds: ['evt-10'],
      }),
    ).toThrow(/tombstoned/);
  });
});
