import { afterEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { ExecutiveMemoryRepository } from '../../src/agent/team-coordinator/learning/repository';
import { evaluateMemoryPromotion } from '../../src/agent/team-coordinator/learning/memory-policy';

const openDbs: Database[] = [];
afterEach(() => {
  while (openDbs.length > 0) openDbs.pop()?.close();
});

const workspaceId = '20000000-0000-4000-8000-000000000001';
const projectA = '20000000-0000-4000-8000-000000000002';
const projectB = '20000000-0000-4000-8000-000000000003';

describe('scoped versioned executive memory (TC21)', () => {
  test('denies employee statements from promoting into owner rules and enforces trust precedence', () => {
    const decision = evaluateMemoryPromotion({
      actorKind: 'participant',
      kind: 'owner_rule',
      hasOwnerApproval: false,
      hasSourceEvents: true,
    });
    expect(decision.allowed).toBe(false);
    expect(decision.reasonCode).toBe('participant_cannot_promote_owner_rule');

    const ownerDecision = evaluateMemoryPromotion({
      actorKind: 'owner',
      kind: 'owner_rule',
      hasOwnerApproval: true,
      hasSourceEvents: true,
    });
    expect(ownerDecision.allowed).toBe(true);
  });

  test('persists immutable versions and isolates retrieval by project scope', () => {
    const db = new Database(':memory:');
    openDbs.push(db);
    const repo = new ExecutiveMemoryRepository(db, { now: () => Date.UTC(2026, 11, 4, 12, 0) });

    const created = repo.createMemory({
      workspaceId,
      projectId: projectA,
      kind: 'owner_rule',
      normalizedKey: 'pricing.review',
      content: 'Finance must review pricing before delivery',
      authorPrincipalId: 'owner-1',
      sourceEventIds: ['evt-1'],
    });
    expect(created.revision).toBe(1);
    expect(created.status).toBe('active');

    const updated = repo.updateMemory({
      workspaceId,
      memoryId: created.memoryId,
      expectedRevision: 1,
      content: 'Finance must review pricing for enterprise quotes',
      authorPrincipalId: 'owner-1',
      sourceEventIds: ['evt-2'],
    });
    expect(updated.revision).toBe(2);

    expect(repo.listActive({ workspaceId, projectId: projectA })).toHaveLength(1);
    expect(repo.listActive({ workspaceId, projectId: projectB })).toHaveLength(0);
  });
});
