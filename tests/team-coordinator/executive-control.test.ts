import { describe, expect, test } from 'bun:test';
import { decideRoomApproval, buildExecutiveBriefing } from '../../src/agent/team-coordinator/executive/decision-room';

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
  });
});
