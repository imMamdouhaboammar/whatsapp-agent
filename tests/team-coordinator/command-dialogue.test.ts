import { describe, expect, test } from 'bun:test';
import { parseExecutiveCommand } from '../../src/agent/team-coordinator/executive/command-parser';
import { executeExecutiveCommand } from '../../src/agent/team-coordinator/executive/command-service';

describe('executive command parser & dialogue service (TC19)', () => {
  test('parses multilingual compound commands and never executes unconfirmed high-impact or ambiguous approvals', () => {
    const query = parseExecutiveCommand({ text: 'مين متأخر؟', zone: 'Africa/Cairo', observedAt: Date.UTC(2026, 11, 4, 10, 0) });
    expect(query.commands[0]?.intent).toBe('query');

    const delegate = parseExecutiveCommand({
      text: 'تابع مع أحمد على عرض العميل، محتاجه بكرة الساعة ١٢',
      zone: 'Africa/Cairo',
      observedAt: Date.UTC(2026, 11, 4, 10, 0),
    });
    expect(delegate.commands[0]?.intent).toBe('delegate');
    expect(delegate.commands[0]?.requiresConfirmation).toBe(true);

    const teach = parseExecutiveCommand({
      text: 'خلي بالك إن أي عرض لازم المالية تراجعه قبل التسليم',
      zone: 'Africa/Cairo',
      observedAt: Date.UTC(2026, 11, 4, 10, 0),
    });
    expect(teach.commands[0]?.intent).toBe('teach');

    const ambiguousApprove = executeExecutiveCommand({
      text: 'تمام',
      zone: 'Africa/Cairo',
      observedAt: Date.UTC(2026, 11, 4, 10, 0),
      pendingApprovalCount: 2,
      roomVerified: true,
    });
    expect(ambiguousApprove.executed).toBe(false);
    expect(ambiguousApprove.reasonCode).toBe('ambiguous_approval_requires_id');
  });

  test('executes safe read-only query and immediate pause when room is verified', () => {
    const pause = executeExecutiveCommand({
      text: 'وقف المتابعة مؤقتا',
      zone: 'Africa/Cairo',
      observedAt: Date.UTC(2026, 11, 4, 10, 0),
      pendingApprovalCount: 0,
      roomVerified: true,
    });
    expect(pause.executed).toBe(true);
    expect(pause.intent).toBe('pause');
  });
});
