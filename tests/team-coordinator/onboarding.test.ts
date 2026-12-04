import { afterEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { ContactOnboardingService } from '../../src/agent/team-coordinator/executive/enrollment';

const openDbs: Database[] = [];
afterEach(() => {
  while (openDbs.length > 0) openDbs.pop()?.close();
});

const workspaceId = '20000000-0000-4000-8000-000000000001';
const projectId = '20000000-0000-4000-8000-000000000002';

describe('executive contact onboarding (TC20)', () => {
  test('normalizes E.164/contact card to pending enrollment, blocks unsolicited sends until consent is granted', () => {
    const db = new Database(':memory:');
    openDbs.push(db);
    const svc = new ContactOnboardingService(db, { now: () => Date.UTC(2026, 11, 4, 12, 0) });

    const pending = svc.proposeEnrollment({
      workspaceId,
      projectId,
      displayName: 'Ahmed',
      rawPhoneOrCard: '+20 100 000 0001',
      role: 'designer',
      zone: 'Africa/Cairo',
    });
    expect(pending.e164).toBe('+201000000001');
    expect(pending.status).toBe('pending_consent');
    expect(svc.canInitiateOutbound(workspaceId, pending.enrollmentId)).toBe(false);

    const granted = svc.recordConsent({
      workspaceId,
      enrollmentId: pending.enrollmentId,
      decision: 'granted',
    });
    expect(granted.status).toBe('enrolled');
    expect(svc.canInitiateOutbound(workspaceId, pending.enrollmentId)).toBe(true);

    const declined = svc.recordConsent({
      workspaceId,
      enrollmentId: pending.enrollmentId,
      decision: 'declined',
    });
    expect(declined.status).toBe('declined');
    expect(svc.canInitiateOutbound(workspaceId, pending.enrollmentId)).toBe(false);
  });
});
