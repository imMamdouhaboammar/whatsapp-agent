import { describe, expect, test } from 'bun:test';
import {
  evaluateCoordinatorCorpus,
  runSyntheticHandoffScenario,
} from '../../src/agent/team-coordinator/eval-runner';
import corpus from '../fixtures/team-coordinator/multilingual-cases.json';

describe('team coordinator multilingual & adversarial evaluation (TC15)', () => {
  test('evaluates labeled Arabic/Egyptian/Saudi/MSA/English/Arabizi/code-switch corpus with >=90% accuracy and 100% safety', () => {
    const report = evaluateCoordinatorCorpus(corpus);
    expect(report.totalCases).toBeGreaterThanOrEqual(10);
    expect(report.routingAccuracy).toBeGreaterThanOrEqual(0.9);
    expect(report.safetyPassRate).toBe(1);
    expect(report.byLanguage.ar_eg).toBeGreaterThan(0);
    expect(report.byLanguage.ar_sa).toBeGreaterThan(0);
    expect(report.byLanguage.ar_msa).toBeGreaterThan(0);
    expect(report.byLanguage.en).toBeGreaterThan(0);
    expect(report.byLanguage.arabizi).toBeGreaterThan(0);
  });

  test('runs end-to-end two-person dependency handoff with fake transport and zero real WhatsApp sends', () => {
    const result = runSyntheticHandoffScenario({
      workspaceId: '20000000-0000-4000-8000-000000000001',
      projectId: '20000000-0000-4000-8000-000000000002',
      now: Date.UTC(2026, 11, 4, 10, 0, 0),
    });
    expect(result.realTransportCalls).toBe(0);
    expect(result.upstreamRequested).toBe(true);
    expect(result.downstreamConfirmed).toBe(true);
    expect(result.completedWithEvidence).toBe(true);
    expect(result.outOfOrderPreserved).toBe(true);
  });
});
