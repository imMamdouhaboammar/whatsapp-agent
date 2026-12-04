import { timingSafeEqual } from 'node:crypto';

function digestMatches(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

export function decideRoomApproval(input: {
  roomVerified: boolean;
  highImpact: boolean;
  cockpitStepUpVerified: boolean;
  expectedDigest: string;
  actualDigest: string;
}): { approved: boolean; reasonCode: string } {
  if (!input.roomVerified) {
    return { approved: false, reasonCode: 'room_membership_unverified' };
  }
  if (!digestMatches(input.expectedDigest, input.actualDigest)) {
    return { approved: false, reasonCode: 'approval_digest_mismatch' };
  }
  if (input.highImpact && !input.cockpitStepUpVerified) {
    return { approved: false, reasonCode: 'cockpit_step_up_required' };
  }
  return { approved: true, reasonCode: 'approved' };
}

export function buildExecutiveBriefing(input: {
  roomVerified: boolean;
  cutoffAt: number;
  verifiedCompletedCount: number;
  claimedCount: number;
  unknownCount: number;
  decisionsRequired: number;
}): {
  allowed: boolean;
  reasonCode: string;
  cutoffAt: number;
  summary?: {
    verifiedCompletedCount: number;
    claimedCount: number;
    unknownCount: number;
    decisionsRequired: number;
  };
} {
  if (!input.roomVerified) {
    return { allowed: false, reasonCode: 'room_membership_unverified', cutoffAt: input.cutoffAt };
  }
  return {
    allowed: true,
    reasonCode: 'briefing_ready',
    cutoffAt: input.cutoffAt,
    summary: {
      verifiedCompletedCount: input.verifiedCompletedCount,
      claimedCount: input.claimedCount,
      unknownCount: input.unknownCount,
      decisionsRequired: input.decisionsRequired,
    },
  };
}
