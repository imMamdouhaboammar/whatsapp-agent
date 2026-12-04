import { describe, expect, test } from 'bun:test';
import {
  CoordinatorMetricsRegistry,
  evaluateReleaseReadiness,
} from '../../src/agent/team-coordinator/observability';

describe('team coordinator observability and release readiness (TC16)', () => {
  test('tracks bounded metrics without PII/phone/text labels and enforces daily cost ceiling', () => {
    const metrics = new CoordinatorMetricsRegistry({ dailyCostCeilingUsd: 5.0 });
    metrics.recordIntakeLatencyMs(42);
    metrics.recordModelUsage({ estimatedCostUsd: 3.0, tokensIn: 1200, tokensOut: 300 });
    expect(metrics.isBudgetExhausted()).toBe(false);
    metrics.recordModelUsage({ estimatedCostUsd: 2.5, tokensIn: 1000, tokensOut: 250 });
    expect(metrics.isBudgetExhausted()).toBe(true);

    const snapshot = metrics.snapshot();
    expect(snapshot.intakeCount).toBe(1);
    expect(snapshot.totalEstimatedCostUsd).toBe(5.5);
    expect(snapshot.costKnown).toBe(true);
    expect(JSON.stringify(snapshot)).not.toMatch(/\+201|\+966|@s\.whatsapp\.net/);
  });

  test('fails closed on release readiness when transport compliance or backup drill is missing', () => {
    const blocked = evaluateReleaseReadiness({
      mode: 'copilot',
      transport: 'baileys',
      baileysComplianceApproved: false,
      dbHealthy: true,
      backupDrillPassed: false,
      customerRegressionPassed: true,
    });
    expect(blocked.ready).toBe(false);
    expect(blocked.reasons).toContain('baileys_compliance_unapproved');
    expect(blocked.reasons).toContain('backup_drill_incomplete');

    const ready = evaluateReleaseReadiness({
      mode: 'shadow',
      transport: 'meta-cloud',
      baileysComplianceApproved: false,
      dbHealthy: true,
      backupDrillPassed: true,
      customerRegressionPassed: true,
    });
    expect(ready.ready).toBe(true);
    expect(ready.reasons).toEqual([]);
  });
});
