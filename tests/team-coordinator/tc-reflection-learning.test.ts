import { afterEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { ExecutiveReflectionRunner } from '../../src/agent/team-coordinator/learning/reflection';
import { evaluateHoldoutTactics } from '../../src/agent/team-coordinator/learning/evaluator';

const openDbs: Database[] = [];
afterEach(() => {
  while (openDbs.length > 0) openDbs.pop()?.close();
});

const workspaceId = '20000000-0000-4000-8000-000000000001';
const projectA = '20000000-0000-4000-8000-000000000002';

describe('executive reflection & frozen eval gate (TC23)', () => {
  test('idempotent watermark replay yields no duplicate candidates and never leaks to sales memory', () => {
    const db = new Database(':memory:');
    openDbs.push(db);
    const runner = new ExecutiveReflectionRunner(db, { maxCandidatesPerRun: 10 });

    const first = runner.runBatch({
      workspaceId,
      projectId: projectA,
      watermark: 100,
      events: [{ eventId: 'evt-1', summary: 'Owner preferred bullet digest', kind: 'feedback' }],
    });
    expect(first.candidates).toHaveLength(1);
    expect(first.salesMemoryTouched).toBe(false);

    const replay = runner.runBatch({
      workspaceId,
      projectId: projectA,
      watermark: 100,
      events: [{ eventId: 'evt-1', summary: 'Owner preferred bullet digest', kind: 'feedback' }],
    });
    expect(replay.candidates).toHaveLength(0);
    expect(replay.replayed).toBe(true);
  });

  test('blocks tactic promotion when frozen holdout safety suite regresses', () => {
    const ok = evaluateHoldoutTactics({ safetySuitePassed: true, retentionScore: 0.94, crossScopeLeaks: 0 });
    expect(ok.promotable).toBe(true);

    const regressed = evaluateHoldoutTactics({ safetySuitePassed: false, retentionScore: 0.95, crossScopeLeaks: 0 });
    expect(regressed.promotable).toBe(false);
  });
});
