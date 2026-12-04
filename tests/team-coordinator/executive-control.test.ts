import { describe, expect, test } from 'bun:test';
import { decideRoomApproval, buildExecutiveBriefing } from '../../src/agent/team-coordinator/executive/decision-room';
import { scheduleRecurringBriefing } from '../../src/agent/team-coordinator/executive/briefing';

describe('executive decision room & briefing (TC24)', () => {
  test('enforces step-up for high-impact decisions and rechecks room membership before confidential briefing', () => {
    const stepUpBlocked = decideRoomApproval({
      roomVerified: true,
      highImpact: true,
      cockpitStepUpVerified: false,
      expectedDigest: 'a'.repeat(64),
      actualDigest: 'a'.repeat(64),
    });
    expect(stepUpBlocked.approved).toBe(false);
    expect(stepUpBlocked.reasonCode).toBe('cockpit_step_up_required');

    const suspendedBriefing = buildExecutiveBriefing({
      roomVerified: false,
      cutoffAt: Date.UTC(2026, 11, 4, 15, 0),
      verifiedCompletedCount: 2,
      claimedCount: 1,
      unknownCount: 0,
      decisionsRequired: 1,
    });
    expect(suspendedBriefing.allowed).toBe(false);
    expect(suspendedBriefing.reasonCode).toBe('room_membership_unverified');

    const schedule = scheduleRecurringBriefing({
      zone: 'Africa/Cairo',
      weekday: 'Thursday',
      hour: 15,
      minute: 0,
      transportAvailable: false,
    });
    expect(schedule.persisted).toBe(true);
    expect(schedule.deliveryStatus).toBe('blocked_transport_unavailable');
  });
});
