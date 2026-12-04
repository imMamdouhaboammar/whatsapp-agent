import { randomUUID } from 'node:crypto';
import type { Database } from 'bun:sqlite';

export type EnrollmentStatus = 'pending_consent' | 'enrolled' | 'declined' | 'revoked';

export interface EnrollmentRecord {
  enrollmentId: string;
  workspaceId: string;
  projectId: string;
  displayName: string;
  e164: string;
  role: string;
  zone: string;
  status: EnrollmentStatus;
  updatedAt: number;
}

const TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS tc_contact_enrollments (
    enrollment_id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    display_name TEXT NOT NULL,
    e164 TEXT NOT NULL,
    role TEXT NOT NULL,
    zone TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending_consent', 'enrolled', 'declined', 'revoked')),
    updated_at INTEGER NOT NULL,
    UNIQUE (workspace_id, project_id, e164)
  ) STRICT;
`;

export function normalizeE164(raw: string): string {
  const digits = raw.replaceAll(/[^+\d]/g, '');
  if (!/^\+[1-9]\d{7,14}$/.test(digits)) {
    throw new Error('invalid_e164_phone');
  }
  return digits;
}

export class ContactOnboardingService {
  private readonly db: Database;
  private readonly now: () => number;

  constructor(db: Database, options?: { now?: () => number }) {
    this.db = db;
    this.now = options?.now ?? (() => Date.now());
    this.db.run(TABLE_SQL);
  }

  proposeEnrollment(input: {
    workspaceId: string;
    projectId: string;
    displayName: string;
    rawPhoneOrCard: string;
    role: string;
    zone: string;
  }): EnrollmentRecord {
    const e164 = normalizeE164(input.rawPhoneOrCard);
    const enrollmentId = randomUUID();
    const updatedAt = this.now();

    this.db
      .prepare(
        `INSERT INTO tc_contact_enrollments (
           enrollment_id, workspace_id, project_id, display_name, e164, role, zone, status, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending_consent', ?)`,
      )
      .run(
        enrollmentId,
        input.workspaceId,
        input.projectId,
        input.displayName.trim(),
        e164,
        input.role.trim(),
        input.zone.trim(),
        updatedAt,
      );

    return {
      enrollmentId,
      workspaceId: input.workspaceId,
      projectId: input.projectId,
      displayName: input.displayName.trim(),
      e164,
      role: input.role.trim(),
      zone: input.zone.trim(),
      status: 'pending_consent',
      updatedAt,
    };
  }

  recordConsent(input: {
    workspaceId: string;
    enrollmentId: string;
    decision: 'granted' | 'declined' | 'revoked';
  }): EnrollmentRecord {
    const status: EnrollmentStatus =
      input.decision === 'granted' ? 'enrolled' : input.decision === 'declined' ? 'declined' : 'revoked';
    const updatedAt = this.now();
    this.db
      .prepare(
        `UPDATE tc_contact_enrollments
         SET status = ?, updated_at = ?
         WHERE workspace_id = ? AND enrollment_id = ?`,
      )
      .run(status, updatedAt, input.workspaceId, input.enrollmentId);

    const row = this.getEnrollment(input.workspaceId, input.enrollmentId);
    if (!row) throw new Error('enrollment_not_found');
    return row;
  }

  canInitiateOutbound(workspaceId: string, enrollmentId: string): boolean {
    const row = this.getEnrollment(workspaceId, enrollmentId);
    return row?.status === 'enrolled';
  }

  getEnrollment(workspaceId: string, enrollmentId: string): EnrollmentRecord | undefined {
    const row = this.db
      .query<
        {
          enrollment_id: string;
          workspace_id: string;
          project_id: string;
          display_name: string;
          e164: string;
          role: string;
          zone: string;
          status: EnrollmentStatus;
          updated_at: number;
        },
        [string, string]
      >(
        `SELECT enrollment_id, workspace_id, project_id, display_name, e164, role, zone, status, updated_at
         FROM tc_contact_enrollments
         WHERE workspace_id = ? AND enrollment_id = ?`,
      )
      .get(workspaceId, enrollmentId);
    if (!row) return undefined;
    return {
      enrollmentId: row.enrollment_id,
      workspaceId: row.workspace_id,
      projectId: row.project_id,
      displayName: row.display_name,
      e164: row.e164,
      role: row.role,
      zone: row.zone,
      status: row.status,
      updatedAt: row.updated_at,
    };
  }
}
