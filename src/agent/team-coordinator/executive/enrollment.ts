import { randomUUID } from 'node:crypto';
import type { Database } from 'bun:sqlite';
import { sqliteTransaction } from '../../../domain/sqlite-values';
import { isEpochMillis, isTeamCoordinatorId } from '../contracts';
import type { TeamPolicyStore } from '../policy-store';
import type { ContactIdentityDirectory } from '../../../identity/contact-directory';
import { runMigrations } from '../../../persistence/sqlite/migrations';

/** Evidence must be resolved by a trusted host adapter, never supplied as an owner assertion. */
export interface ConsentEvidence {
  receiptId: string;
  workspaceId: string;
  projectId: string;
  enrollmentId: string;
  contactId: string;
  jid: string;
  identityVersion: number;
  transportAccountId: string;
  decision: 'granted' | 'declined' | 'revoked';
  scope: 'project_coordination';
  method: 'participant_message';
  observedAt: number;
}
export interface ConsentAuthority {
  policy: TeamPolicyStore;
  directory: ContactIdentityDirectory;
  canManageProject: (scope: {workspaceId: string; projectId: string; actorId: string}, db: Database) => boolean;
  verifyEvidence: (evidence: Readonly<ConsentEvidence>) => boolean;
}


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
  private readonly authority?: ConsentAuthority;

  constructor(db: Database, options?: { now?: () => number; consentAuthority?: ConsentAuthority }) {
    this.db = db;
    this.now = options?.now ?? (() => Date.now());
    this.authority = options?.consentAuthority;
    if (this.authority && !this.authority.policy.usesDatabase(db)) throw new Error('consent_authority_database_mismatch');
    runMigrations(db, 'team_coordinator.enrollment', [{ version: 1, name: 'baseline', up: () => {
      this.db.run(TABLE_SQL);
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS tc_contact_consent_evidence (
          receipt_id TEXT PRIMARY KEY,
          workspace_id TEXT NOT NULL,
          project_id TEXT NOT NULL,
          enrollment_id TEXT NOT NULL REFERENCES tc_contact_enrollments(enrollment_id),
          contact_id TEXT NOT NULL,
          generation INTEGER NOT NULL CHECK (generation > 0),
          record_json TEXT NOT NULL,
          UNIQUE (enrollment_id, generation)
        ) STRICT;
      `);
    } }]);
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
    evidence?: ConsentEvidence;
  }): EnrollmentRecord {
    return sqliteTransaction(this.db, 'immediate', () => {
      const current = this.getEnrollment(input.workspaceId, input.enrollmentId);
      if (!current) throw new Error('enrollment_not_found');
      // Canceling a pending request does not represent a participant consent event,
      // but still requires project management authorization when authority is bound.
      if (input.decision === 'revoked' && !input.evidence && current.status === 'pending_consent') {
        if (this.authority) {
          const owner = { workspaceId: current.workspaceId, actorId: this.authority.policy.authority.ownerId, role: 'owner' as const };
          if (!Object.is(this.authority.canManageProject({ ...owner, projectId: current.projectId }, this.db), true)) {
            throw new Error('verified_consent_required');
          }
        }
        return this.updateStatus(current, 'revoked');
      }
      const authority = this.authority, proof = input.evidence;
      const latestEvidence = this.db
        .query<{ record_json: string }, [string]>(
          'SELECT record_json FROM tc_contact_consent_evidence WHERE enrollment_id=? ORDER BY generation DESC LIMIT 1',
        )
        .get(current.enrollmentId);
      const parsedLatest: unknown = latestEvidence ? JSON.parse(latestEvidence.record_json) : undefined;
      const latestObservedAt =
        typeof parsedLatest === 'object' && parsedLatest !== null && 'observedAt' in parsedLatest
          ? parsedLatest.observedAt
          : undefined;
      if (!authority || !proof || ![proof.receiptId, proof.workspaceId, proof.projectId, proof.enrollmentId,
        proof.contactId, proof.transportAccountId].every(isTeamCoordinatorId)
        || Object.keys(proof).length !== 12
        || proof.workspaceId !== current.workspaceId || proof.projectId !== current.projectId
        || proof.enrollmentId !== current.enrollmentId || proof.decision !== input.decision
        || proof.scope !== 'project_coordination' || proof.method !== 'participant_message'
        || !isEpochMillis(proof.observedAt) || proof.observedAt > this.now()
        || (typeof latestObservedAt === 'number' && proof.observedAt < latestObservedAt)
        || !Number.isSafeInteger(proof.identityVersion) || proof.identityVersion < 1
        || proof.transportAccountId !== authority.policy.authority.transportAccountId) {
        throw new Error('verified_consent_required');
      }
      const owner = { workspaceId: current.workspaceId, actorId: authority.policy.authority.ownerId, role: 'owner' as const };
      if (!Object.is(authority.canManageProject({ ...owner, projectId: current.projectId }, this.db), true)
        || !Object.is(authority.verifyEvidence(Object.freeze({...proof})), true)) throw new Error('verified_consent_required');
      const identity = authority.directory.resolve({brandId: authority.policy.authority.brandId, jid: proof.jid});
      // Phone-number request must resolve to the verified canonical phone identity.
      const phone = authority.directory.resolve({brandId: authority.policy.authority.brandId, jid: current.e164.slice(1)+'@s.whatsapp.net'});
      if (!identity?.verified || identity.kind !== 'direct' || identity.contactId !== proof.contactId
        || identity.version !== proof.identityVersion || !phone?.verified || phone.contactId !== identity.contactId) {
        throw new Error('verified_consent_required');
      }
      if (this.db.query('SELECT 1 FROM tc_contact_consent_evidence WHERE receipt_id=?').get(proof.receiptId)) {
        throw new Error('consent_evidence_replayed');
      }
      const scope = {workspaceId: current.workspaceId, projectId: current.projectId};
      const initialEvidence = this.db
        .query<{ contact_id: string }, [string]>(
          'SELECT contact_id FROM tc_contact_consent_evidence WHERE enrollment_id=? ORDER BY generation ASC LIMIT 1',
        )
        .get(current.enrollmentId);
      const policyMemberId = initialEvidence?.contact_id ?? proof.contactId;
      const member = authority.policy.readEnrollment(scope, policyMemberId);
      let status: EnrollmentStatus;
      const canGrant = current.status === 'pending_consent' || current.status === 'declined' || current.status === 'revoked';
      if (input.decision === 'granted' && canGrant && !member?.active) {
        authority.policy.recordEnrollment(owner, {...scope, memberId:policyMemberId, jid:phone.jid,
          intent:'grant', consentSource:proof.receiptId, expectedRevision:member?.revision??0,
          expectedIdentity: { contactId: identity.contactId, version: identity.version }}, this.now());
        status = 'enrolled';
      } else if (input.decision === 'declined' && current.status === 'pending_consent') {
        status = 'declined';
      } else if (input.decision === 'revoked' && current.status === 'enrolled' && member?.active) {
        authority.policy.recordEnrollment(owner, {...scope, memberId:policyMemberId, jid:phone.jid,
          intent:'revoke', consentSource:proof.receiptId, expectedRevision:member.revision,
          expectedIdentity: { contactId: identity.contactId, version: identity.version }}, this.now());
        status = 'revoked';
      } else throw new Error('consent_transition_conflict');
      const generation = (this.db.query<{n:number},[string]>('SELECT count(*) AS n FROM tc_contact_consent_evidence WHERE enrollment_id=?').get(current.enrollmentId)?.n??0)+1;
      this.db.query('INSERT INTO tc_contact_consent_evidence(receipt_id,workspace_id,project_id,enrollment_id,contact_id,generation,record_json) VALUES (?,?,?,?,?,?,?)')
        .run(proof.receiptId,current.workspaceId,current.projectId,current.enrollmentId,proof.contactId,generation,JSON.stringify(proof));
      return this.updateStatus(current,status);
    });
  }

  private updateStatus(current: EnrollmentRecord, status: EnrollmentStatus): EnrollmentRecord {
    const updatedAt = this.now();
    this.db.query('UPDATE tc_contact_enrollments SET status=?,updated_at=? WHERE workspace_id=? AND project_id=? AND enrollment_id=?')
      .run(status,updatedAt,current.workspaceId,current.projectId,current.enrollmentId);
    return {...current,status,updatedAt};
  }

  /** Onboarding alone is never an authority to initiate an outbound effect. */
  canInitiateOutbound(_workspaceId: string, _enrollmentId: string): boolean {
    return false;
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
