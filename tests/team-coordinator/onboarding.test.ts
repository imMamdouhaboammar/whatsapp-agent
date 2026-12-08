import { afterEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { ContactIdentityDirectory } from '../../src/identity/contact-directory';
import { TeamCoordinatorRepository } from '../../src/agent/team-coordinator/repository';
import { TeamPolicyStore } from '../../src/agent/team-coordinator/policy-store';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type ConsentEvidence, ContactOnboardingService } from '../../src/agent/team-coordinator/executive/enrollment';

const openDbs: Database[] = [];
afterEach(() => {
  while (openDbs.length > 0) openDbs.pop()?.close();
});

const workspaceId = '20000000-0000-4000-8000-000000000001';
const projectId = '20000000-0000-4000-8000-000000000002';

describe('executive contact onboarding (TC20)', () => {
  test('normalizes E.164 and records consent only through scoped evidence and authoritative membership', () => {
    const dir = mkdtempSync(join(tmpdir(),'wa-tc-consent-'));
    const db = new Database(join(dir,'team.sqlite'));
    db.exec('PRAGMA foreign_keys=ON');
    const brandId='qa-consent', jid='201000000001@s.whatsapp.net', alias='812345@lid';
    const identityReceipt=crypto.randomUUID();
    const directory=new ContactIdentityDirectory({dbPath:join(dir,'identity.sqlite'),verifyEvidence:claim =>
      claim.brandId===brandId&&claim.primaryJid===jid&&claim.relatedJid===alias&&claim.source==='provider_verified'&&claim.evidenceRef===identityReceipt});
    try {
      const now=Date.UTC(2026,11,4,12,0);
      const authority={workspaceId,ownerId:crypto.randomUUID(),coordinatorId:crypto.randomUUID(),brandId,transportAccountId:crypto.randomUUID()};
      const owner={workspaceId,actorId:authority.ownerId,role:'owner' as const};
      const repo=new TeamCoordinatorRepository(db);
      repo.createProject(workspaceId,projectId);
      const objectiveId=crypto.randomUUID(), scope={workspaceId,projectId,objectiveId};
      repo.createObjective(scope);
      const policy=new TeamPolicyStore(db,authority,directory);
      let accepted:ConsentEvidence|undefined;
      const svc=new ContactOnboardingService(db,{now:()=>now,consentAuthority:{policy,directory,
        canManageProject:(candidate,tx)=>tx===db&&tx.inTransaction&&candidate.workspaceId===workspaceId&&candidate.projectId===projectId&&candidate.actorId===owner.actorId,
        verifyEvidence:e=>JSON.stringify(e)===JSON.stringify(accepted)}});
      const pending=svc.proposeEnrollment({workspaceId,projectId,displayName:'QA',rawPhoneOrCard:'+20 100 000 0001',role:'designer',zone:'Africa/Cairo'});
      expect(pending.e164).toBe('+201000000001');
      expect(pending.status).toBe('pending_consent');
      expect(svc.canInitiateOutbound(workspaceId,pending.enrollmentId)).toBe(false);
      directory.observeAlias({brandId,jid});directory.observeAlias({brandId,jid:alias});
      const unverified=directory.resolve({brandId,jid});
      if (!unverified) throw new Error('Expected observed identity');
      const proof:ConsentEvidence={receiptId:crypto.randomUUID(),workspaceId,projectId,enrollmentId:pending.enrollmentId,
        contactId:unverified.contactId,jid,identityVersion:unverified.version,transportAccountId:authority.transportAccountId,
        decision:'granted',scope:'project_coordination',method:'participant_message',observedAt:now};
      const apply=(e:ConsentEvidence)=>svc.recordConsent({workspaceId,enrollmentId:pending.enrollmentId,decision:e.decision,evidence:e});
      accepted=proof;
      expect(()=>apply(proof)).toThrow('verified_consent_required');
      directory.verifyAliasRelationship({brandId,primaryJid:jid,relatedJid:alias,source:'provider_verified',evidenceRef:identityReceipt});
      const verified=directory.resolve({brandId,jid});
      if (!verified) throw new Error('Expected verified identity');
      const valid={...proof,contactId:verified.contactId,identityVersion:verified.version};
      accepted=valid;
      expect(()=>apply({...valid,projectId:crypto.randomUUID()})).toThrow('verified_consent_required');
      expect(()=>apply({...valid,transportAccountId:crypto.randomUUID()})).toThrow('verified_consent_required');
      expect(()=>apply({...valid,receiptId:crypto.randomUUID()})).toThrow('verified_consent_required');
      expect(apply(valid).status).toBe('enrolled');
      expect(policy.readEnrollment(scope,valid.contactId)).toMatchObject({active:true,consentSource:valid.receiptId});
      expect(()=>apply(valid)).toThrow('consent_evidence_replayed');
      expect(svc.canInitiateOutbound(workspaceId,pending.enrollmentId)).toBe(false);
      const grant={...scope,grantId:crypto.randomUUID(),expectedRevision:0,memberIds:[valid.contactId],actions:['ask'] as const,
        purpose:'qa',mode:'shadow' as const,maxActions:1,startsAt:now,endsAt:now+10000,policyRevision:1,approvedInstructionIds:[]};
      expect(policy.issueGrant(owner,grant).revision).toBe(1);
      expect(()=>svc.recordConsent({workspaceId,enrollmentId:pending.enrollmentId,decision:'revoked'})).toThrow('verified_consent_required');
      const revoked={...valid,receiptId:crypto.randomUUID(),decision:'revoked' as const};
      accepted=revoked;
      expect(apply(revoked).status).toBe('revoked');
      expect(policy.readEnrollment(scope,valid.contactId)).toMatchObject({active:false,revision:2});
      expect(()=>policy.issueGrant(owner,{...grant,expectedRevision:1})).toThrow('without active enrollment');
      expect(db.query('SELECT generation FROM tc_contact_consent_evidence ORDER BY generation').all()).toEqual([{generation:1},{generation:2}]);
      expect(db.query('SELECT count(*) AS n FROM tc_outbox').get()).toEqual({n:0});
      using check=new Database(join(dir,'team.sqlite'),{readonly:true});
      expect(check.query('SELECT status FROM tc_contact_enrollments').get()).toEqual({status:'revoked'});
      expect(check.query('SELECT count(*) AS n FROM tc_enrollments').get()).toEqual({n:2});
      // Stale observedAt older than latest evidence is rejected; fresh observedAt allows rejoining after revocation.
      const staleRejoin={...valid,receiptId:crypto.randomUUID(),observedAt:now-1};
      accepted=staleRejoin;
      expect(()=>apply(staleRejoin)).toThrow('verified_consent_required');
      const rejoin={...valid,receiptId:crypto.randomUUID(),observedAt:now};
      accepted=rejoin;
      expect(apply(rejoin).status).toBe('enrolled');
      expect(policy.readEnrollment(scope,valid.contactId)).toMatchObject({active:true,revision:3});
    } finally {db.close();directory.close();rmSync(dir,{recursive:true,force:true});}
  });

  test('rejects pending revocation when authority denies project management', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wa-tc-unauth-'));
    const db = new Database(join(dir, 'team.sqlite'));
    db.exec('PRAGMA foreign_keys=ON');
    const brandId = 'qa-unauth';
    const directory = new ContactIdentityDirectory({ dbPath: join(dir, 'identity.sqlite') });
    try {
      const authority = { workspaceId, ownerId: crypto.randomUUID(), coordinatorId: crypto.randomUUID(), brandId, transportAccountId: crypto.randomUUID() };
      const policy = new TeamPolicyStore(db, authority, directory);
      const svc = new ContactOnboardingService(db, {
        now: () => Date.UTC(2026, 11, 4, 12, 0),
        consentAuthority: { policy, directory, canManageProject: () => false, verifyEvidence: () => false },
      });
      const pending = svc.proposeEnrollment({ workspaceId, projectId, displayName: 'QA', rawPhoneOrCard: '+201000000002', role: 'ops', zone: 'UTC' });
      expect(() => svc.recordConsent({ workspaceId, enrollmentId: pending.enrollmentId, decision: 'revoked' })).toThrow('verified_consent_required');
      expect(svc.getEnrollment(workspaceId, pending.enrollmentId)?.status).toBe('pending_consent');
    } finally {
      db.close();
      directory.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

test('a bare owner assertion cannot turn a pending request into consent or permission to send', () => {
  using db = new Database(':memory:');
  const svc = new ContactOnboardingService(db);
  const pending = svc.proposeEnrollment({workspaceId,projectId,displayName:'QA',rawPhoneOrCard:'+12025550123',role:'QA',zone:'UTC'});
  expect(() => svc.recordConsent({workspaceId,enrollmentId:pending.enrollmentId,decision:'granted'})).toThrow('verified_consent_required');
  expect(svc.getEnrollment(workspaceId,pending.enrollmentId)?.status).toBe('pending_consent');
  expect(svc.canInitiateOutbound(workspaceId,pending.enrollmentId)).toBe(false);
});
