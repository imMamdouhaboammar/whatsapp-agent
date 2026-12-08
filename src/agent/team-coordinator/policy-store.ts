import type { Database } from 'bun:sqlite';
import { isRecord, sqliteTransaction } from '../../domain/sqlite-values';
import type { ContactIdentityDirectory, RecipientBinding } from '../../identity/contact-directory';
import { isEpochMillis, isTeamCoordinatorId, type TaskScope } from './contracts';
import { requireCoordinatorForeignKeys } from './schema';

const ACTIONS = ['ask', 'record_claim', 'request_handoff', 'confirm_receipt', 'schedule',
  'request_approval', 'report', 'propose_change', 'submit_for_review'] as const;
export type TeamAction = typeof ACTIONS[number];
const MODES = ['shadow', 'copilot', 'autopilot', 'paused'] as const;
export type TeamMode = typeof MODES[number];

type ProjectScope = Pick<TaskScope, 'workspaceId' | 'projectId'>;

export interface TeamPrincipal {
  workspaceId: string;
  actorId: string;
  role: 'owner' | 'coordinator' | 'participant';
  binding?: RecipientBinding;
}

export interface TeamAuthority {
  workspaceId: string;
  ownerId: string;
  coordinatorId: string;
  brandId: string;
  transportAccountId: string;
}

export interface EnrollmentCommand extends ProjectScope {
  memberId: string;
  jid: string;
  intent: 'grant' | 'revoke';
  consentSource: string;
  expectedRevision: number;
  expectedIdentity?: { contactId: string; version: number };
}

export interface Enrollment extends ProjectScope {
  memberId: string;
  binding: RecipientBinding;
  transportAccountId: string;
  active: boolean;
  consentSource: string;
  consentGeneration: number;
  verifiedBy: string;
  verifiedAt: number;
  revision: number;
  revokedAt: number | null;
}

export interface GrantCommand extends TaskScope {
  grantId: string;
  expectedRevision: number;
  memberIds: readonly string[];
  actions: readonly TeamAction[];
  purpose: string;
  mode: TeamMode;
  maxActions: number;
  startsAt: number;
  endsAt: number;
  policyRevision: number;
  approvedInstructionIds: readonly string[];
}

interface MemberConsent {
  memberId: string;
  contactId: string;
  generation: number;
}

export type Grant = Omit<GrantCommand, 'expectedRevision'> & {
  memberConsent: MemberConsent[];
  ownerId: string;
  disclosure: 'project_only';
  revision: number;
  revokedAt: number | null;
};

const migration = `
  CREATE TABLE IF NOT EXISTS tc_policy_schema (
    version INTEGER PRIMARY KEY CHECK (version >= 1)
  ) STRICT;
`;

const v1 = `
  CREATE TABLE tc_enrollments (
    workspace_id TEXT NOT NULL, project_id TEXT NOT NULL, member_id TEXT NOT NULL,
    revision INTEGER NOT NULL CHECK (revision >= 1),
    contact_id TEXT NOT NULL, account_id TEXT NOT NULL, consent_ref TEXT NOT NULL,
    active INTEGER NOT NULL CHECK (active IN (0, 1)),
    record_json TEXT NOT NULL,
    PRIMARY KEY (workspace_id, project_id, member_id, revision),
    FOREIGN KEY (workspace_id, project_id) REFERENCES tc_projects(workspace_id, project_id)
  ) STRICT;
  CREATE INDEX tc_enrollments_contact
    ON tc_enrollments(workspace_id, account_id, contact_id, active, member_id);
  CREATE TABLE tc_grants (
    workspace_id TEXT NOT NULL, project_id TEXT NOT NULL, objective_id TEXT NOT NULL, grant_id TEXT NOT NULL,
    revision INTEGER NOT NULL CHECK (revision >= 1),
    record_json TEXT NOT NULL,
    PRIMARY KEY (workspace_id, project_id, objective_id, grant_id, revision),
    FOREIGN KEY (workspace_id, project_id, objective_id)
      REFERENCES tc_objectives(workspace_id, project_id, objective_id)
  ) STRICT;
`;

function requireIds(...values: unknown[]): void {
  if (!values.every(isTeamCoordinatorId)) throw new TypeError('Invalid coordinator policy identifier');
}

export const isRevision = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

export const isTeamMode = (value: unknown): value is TeamMode => MODES.some(mode => mode === value);
export const isTeamAction = (value: unknown): value is TeamAction => ACTIONS.some(action => action === value);

function requireCountLimit(items: readonly unknown[], valid: (value: unknown) => boolean, min: number): void {
  if (!Array.isArray(items) || items.length < min || items.length > 100
    || !items.every(valid) || new Set(items).size !== items.length) {
    throw new TypeError('Invalid coordinator grant list');
  }
}

function validateGrant(input: GrantCommand): void {
  requireIds(input.workspaceId, input.projectId, input.objectiveId, input.grantId);
  requireCountLimit(input.memberIds, isTeamCoordinatorId, 1);
  requireCountLimit(input.actions, isTeamAction, 1);
  requireCountLimit(input.approvedInstructionIds, isTeamCoordinatorId, 0);
  if (!isTeamMode(input.mode) || !isRevision(input.policyRevision)
    || !isRevision(input.maxActions) || input.maxActions < 1 || input.maxActions > 100
    || !isEpochMillis(input.startsAt) || !isEpochMillis(input.endsAt) || input.startsAt >= input.endsAt
    || typeof input.purpose !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(input.purpose)) {
    throw new TypeError('Invalid coordinator grant');
  }
}

function nextRevision(current: number, expected: number): number {
  if (!isRevision(expected) || expected !== current || current === Number.MAX_SAFE_INTEGER) {
    throw new Error('Coordinator policy revision conflict');
  }
  return current + 1;
}

function isRecipientBinding(value: unknown): value is RecipientBinding {
  return isRecord(value) && typeof value.brandId === 'string' && typeof value.jid === 'string'
    && [value.aliasId, value.rawContactId, value.contactId].every(isTeamCoordinatorId)
    && isRevision(value.identityVersion) && value.identityVersion >= 1;
}

function decodeEnrollment(payload: string, scope: ProjectScope, memberId: string): Enrollment {
  const value: unknown = JSON.parse(payload);
  if (!isEnrollment(value) || value.workspaceId !== scope.workspaceId
    || value.projectId !== scope.projectId || value.memberId !== memberId) throw new Error('Invalid stored coordinator enrollment');
  return value;
}

function isEnrollment(value: unknown): value is Enrollment {
  return isRecord(value) && [value.workspaceId, value.projectId, value.memberId, value.transportAccountId,
    value.verifiedBy, value.consentSource].every(isTeamCoordinatorId)
    && isRecipientBinding(value.binding) && typeof value.active === 'boolean'
    && isRevision(value.consentGeneration) && value.consentGeneration >= 1
    && isEpochMillis(value.verifiedAt) && isRevision(value.revision) && value.revision >= 1
    && (value.revokedAt === null || isEpochMillis(value.revokedAt)) && value.active === (value.revokedAt === null);
}

function decodeGrant(payload: string, scope: TaskScope, grantId: string): Grant {
  const value: unknown = JSON.parse(payload);
  if (!isGrant(value) || value.workspaceId !== scope.workspaceId || value.projectId !== scope.projectId
    || value.objectiveId !== scope.objectiveId || value.grantId !== grantId) throw new Error('Invalid stored coordinator grant');
  return value;
}

function isMemberConsent(value: unknown): value is MemberConsent {
  return isRecord(value) && isTeamCoordinatorId(value.memberId) && isTeamCoordinatorId(value.contactId)
    && isRevision(value.generation) && value.generation >= 1;
}

function isGrant(value: unknown): value is Grant {
  if (!isRecord(value)) return false;
  const { memberIds, memberConsent } = value;
  return [value.workspaceId, value.projectId, value.objectiveId,
    value.grantId, value.ownerId].every(isTeamCoordinatorId)
    && value.disclosure === 'project_only' && typeof value.purpose === 'string'
    && isTeamMode(value.mode) && isRevision(value.maxActions) && value.maxActions >= 1
    && isEpochMillis(value.startsAt) && isEpochMillis(value.endsAt) && value.startsAt < value.endsAt
    && isRevision(value.policyRevision) && isRevision(value.revision) && value.revision >= 1
    && (value.revokedAt === null || isEpochMillis(value.revokedAt))
    && Array.isArray(memberIds) && memberIds.every(isTeamCoordinatorId)
    && Array.isArray(memberConsent) && memberConsent.every(isMemberConsent)
    && memberConsent.length === memberIds.length
    && memberConsent.every((entry, index) => entry.memberId === memberIds.at(index))
    && Array.isArray(value.actions) && value.actions.every(isTeamAction)
    && Array.isArray(value.approvedInstructionIds) && value.approvedInstructionIds.every(isTeamCoordinatorId);
}

export class TeamPolicyStore {
  readonly authority: Readonly<TeamAuthority>;

  constructor(private readonly db: Database, authority: TeamAuthority,
    private readonly directory: ContactIdentityDirectory) {
    requireIds(authority.workspaceId, authority.ownerId, authority.coordinatorId, authority.transportAccountId);
    if (!authority.brandId.trim() || authority.ownerId === authority.coordinatorId) {
      throw new TypeError('Invalid trusted coordinator authority');
    }
    this.authority = Object.freeze({ ...authority });
    requireCoordinatorForeignKeys(db);
    sqliteTransaction(db, 'immediate', () => {
      db.exec(migration);
      const current = db.query<{ version: number }, []>('SELECT version FROM tc_policy_schema ORDER BY version DESC LIMIT 1').get();
      if (current?.version === 1) return;
      if (current !== null) throw new Error('Unsupported coordinator policy schema version');
      db.exec(v1);
      db.query('INSERT INTO tc_policy_schema (version) VALUES (1)').run();
    });
  }

  usesDatabase(db: Database): boolean { return this.db === db; }

  isTrustedPrincipal(principal: TeamPrincipal): boolean {
    return this.authority.workspaceId === principal.workspaceId && isTeamCoordinatorId(principal.actorId)
      && ((principal.role === 'owner' && principal.actorId === this.authority.ownerId)
        || (principal.role === 'coordinator' && principal.actorId === this.authority.coordinatorId)
        || (principal.role === 'participant' && principal.actorId !== this.authority.ownerId
          && principal.actorId !== this.authority.coordinatorId));
  }

  readEnrollment(scope: ProjectScope, memberId: string): Enrollment | null {
    requireIds(scope.workspaceId, scope.projectId, memberId);
    if (scope.workspaceId !== this.authority.workspaceId) return null;
    const row = this.db.query<{ record_json: string }, [string, string, string]>(`
      SELECT record_json FROM tc_enrollments
      WHERE workspace_id = ? AND project_id = ? AND member_id = ?
      ORDER BY revision DESC LIMIT 1
    `).get(scope.workspaceId, scope.projectId, memberId);
    return row === null ? null : decodeEnrollment(row.record_json, scope, memberId);
  }

  readGrant(scope: TaskScope, grantId: string): Grant | null {
    requireIds(scope.workspaceId, scope.projectId, scope.objectiveId, grantId);
    if (scope.workspaceId !== this.authority.workspaceId) return null;
    const row = this.db.query<{ record_json: string }, [string, string, string, string]>(`
      SELECT record_json FROM tc_grants
      WHERE workspace_id = ? AND project_id = ? AND objective_id = ? AND grant_id = ?
      ORDER BY revision DESC LIMIT 1
    `).get(scope.workspaceId, scope.projectId, scope.objectiveId, grantId);
    return row === null ? null : decodeGrant(row.record_json, scope, grantId);
  }

  recordEnrollment(actor: TeamPrincipal, input: EnrollmentCommand, now: number): Enrollment {
    this.requireOwner(actor, input);
    requireIds(input.workspaceId, input.projectId, input.memberId, input.consentSource);
    if (!isEpochMillis(now) || (input.intent !== 'grant' && input.intent !== 'revoke')
      || input.memberId === this.authority.ownerId || input.memberId === this.authority.coordinatorId) {
      throw new TypeError('Invalid coordinator enrollment');
    }
    return sqliteTransaction(this.db, 'immediate', () => {
      const current = this.readEnrollment(input, input.memberId);
      const revision = nextRevision(current?.revision ?? 0, input.expectedRevision);
      const record = input.intent === 'revoke'
        ? this.revokedEnrollment(current, revision, input.consentSource, now)
        : this.enrolledMember(input, current, actor.actorId, revision, now);
      this.db.query(`
        INSERT INTO tc_enrollments (
          workspace_id, project_id, member_id, revision, contact_id, account_id, consent_ref, active, record_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(record.workspaceId, record.projectId, record.memberId, record.revision, record.binding.contactId,
        record.transportAccountId, record.consentSource, record.active ? 1 : 0, JSON.stringify(record));
      return record;
    });
  }

  private requireFreshConsent(input: EnrollmentCommand): void {
    const seen = this.db.query(`
      SELECT 1 FROM tc_enrollments
      WHERE workspace_id = ? AND project_id = ? AND member_id = ? AND consent_ref = ? LIMIT 1
    `).get(input.workspaceId, input.projectId, input.memberId, input.consentSource);
    if (seen !== null) throw new Error('Coordinator re-enrollment requires fresh consent');
  }

  private enrolledMember(
    input: EnrollmentCommand, previous: Enrollment | null, actorId: string, revision: number, now: number,
  ): Enrollment {
    const identity = this.directory.resolve({ brandId: this.authority.brandId, jid: input.jid });
    if (!identity || !identity.verified || identity.kind !== 'direct') {
      throw new Error('Coordinator enrollment requires verified direct identity');
    }
    const binding = this.directory.bindRecipient({ brandId: this.authority.brandId, jid: identity.jid });
    if (
      input.expectedIdentity &&
      (binding.contactId !== input.expectedIdentity.contactId ||
        binding.identityVersion !== input.expectedIdentity.version)
    ) {
      throw new Error('Coordinator enrollment identity mismatch');
    }
    const sameConsent = previous?.active === true && previous.consentSource === input.consentSource
      && previous.transportAccountId === this.authority.transportAccountId && previous.binding.contactId === binding.contactId;
    if (!sameConsent) this.requireFreshConsent(input);
    const duplicate = this.db.query(`
      SELECT 1 FROM tc_enrollments e WHERE e.workspace_id = ? AND e.account_id = ? AND e.contact_id = ?
      AND e.active = 1 AND e.member_id <> ? AND NOT EXISTS (
        SELECT 1 FROM tc_enrollments newer WHERE newer.workspace_id = e.workspace_id
        AND newer.project_id = e.project_id AND newer.member_id = e.member_id AND newer.revision > e.revision
      ) LIMIT 1
    `).get(input.workspaceId, this.authority.transportAccountId, binding.contactId, input.memberId);
    if (duplicate !== null) throw new Error('Verified contact already belongs to an active enrollment');
    return {
      workspaceId: input.workspaceId, projectId: input.projectId, memberId: input.memberId, binding,
      transportAccountId: this.authority.transportAccountId, active: true, consentSource: input.consentSource,
      consentGeneration: sameConsent ? previous.consentGeneration : revision,
      verifiedBy: actorId, verifiedAt: now, revision, revokedAt: null,
    };
  }

  private revokedEnrollment(current: Enrollment | null, revision: number, consentSource: string, now: number): Enrollment {
    if (current?.active !== true) throw new Error('Active enrollment required to revoke consent');
    return { ...current, revision, active: false, consentSource, revokedAt: now };
  }

  issueGrant(actor: TeamPrincipal, input: GrantCommand): Grant {
    this.requireOwner(actor, input);
    validateGrant(input);
    return sqliteTransaction(this.db, 'immediate', () => {
      const current = this.readGrant(input, input.grantId);
      const revision = nextRevision(current?.revision ?? 0, input.expectedRevision);
      const memberConsent = input.memberIds.map(memberId => {
        const enrolled = this.readEnrollment(input, memberId);
        if (!enrolled?.active) throw new Error('Grant includes member without active enrollment');
        if (enrolled.transportAccountId !== this.authority.transportAccountId || enrolled.binding.brandId !== this.authority.brandId) {
          throw new Error('Grant requires current verified enrollment');
        }
        try {
          const jid = this.directory.revalidateRecipient(enrolled.binding);
          const identity = this.directory.resolve({ brandId: this.authority.brandId, jid });
          if (
            !identity?.verified ||
            identity.kind !== 'direct' ||
            identity.contactId !== enrolled.binding.contactId ||
            identity.version !== enrolled.binding.identityVersion
          ) {
            throw new Error('Identity unavailable');
          }
        } catch { throw new Error('Grant requires current verified enrollment'); }
        return { memberId, contactId: enrolled.binding.contactId, generation: enrolled.consentGeneration };
      });
      const grant: Grant = {
        workspaceId: input.workspaceId, projectId: input.projectId, objectiveId: input.objectiveId,
        grantId: input.grantId, memberIds: [...input.memberIds], memberConsent, actions: [...input.actions], purpose: input.purpose,
        mode: input.mode, maxActions: input.maxActions, startsAt: input.startsAt, endsAt: input.endsAt,
        policyRevision: input.policyRevision, approvedInstructionIds: [...input.approvedInstructionIds],
        ownerId: actor.actorId, disclosure: 'project_only', revision, revokedAt: null,
      };
      this.insertGrant(grant);
      return grant;
    });
  }

  revokeGrant(actor: TeamPrincipal, scope: TaskScope, grantId: string, expectedRevision: number, now: number): Grant {
    this.requireOwner(actor, scope);
    if (!isEpochMillis(now)) throw new TypeError('Invalid coordinator revocation timestamp');
    return sqliteTransaction(this.db, 'immediate', () => {
      const current = this.readGrant(scope, grantId);
      if (!current || current.revokedAt !== null) throw new Error('Active coordinator grant required');
      const grant = { ...current, revokedAt: now, revision: nextRevision(current.revision, expectedRevision) };
      this.insertGrant(grant);
      return grant;
    });
  }

  readGrantHistory(scope: TaskScope, grantId: string, afterRevision = 0): {items: Grant[]; nextCursor: number | null} {
    requireIds(scope.workspaceId, scope.projectId, scope.objectiveId, grantId);
    if (scope.workspaceId !== this.authority.workspaceId || !isRevision(afterRevision)) throw new Error('Invalid grant history scope');
    const rows = this.db.query<{record_json:string;revision:number},[string,string,string,string,number]>(
      'SELECT record_json, revision FROM tc_grants WHERE workspace_id=? AND project_id=? AND objective_id=? AND grant_id=? AND revision>? ORDER BY revision LIMIT 21'
    ).all(scope.workspaceId,scope.projectId,scope.objectiveId,grantId,afterRevision);
    const items=rows.slice(0,20).map(row=>{
      const record=decodeGrant(row.record_json,scope,grantId);
      if(record.revision!==row.revision)throw new Error('Invalid stored grant revision');
      return record;
    });
    const last = items.at(-1);
    if (rows.length > 20 && !last) throw new Error('Invalid grant history page');
    return {items,nextCursor:rows.length>20 && last ? last.revision : null};
  }

  private requireOwner(actor: TeamPrincipal, scope: ProjectScope): void {
    requireCoordinatorForeignKeys(this.db);
    if (actor.role !== 'owner' || !this.isTrustedPrincipal(actor) || scope.workspaceId !== actor.workspaceId) {
      throw new Error('Coordinator policy mutation requires the authenticated owner');
    }
  }

  private insertGrant(grant: Grant): void {
    this.db.query(`
      INSERT INTO tc_grants (workspace_id, project_id, objective_id, grant_id, revision, record_json)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(grant.workspaceId, grant.projectId, grant.objectiveId, grant.grantId, grant.revision, JSON.stringify(grant));
  }
}
