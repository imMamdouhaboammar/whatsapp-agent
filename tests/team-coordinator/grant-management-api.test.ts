import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { Hono } from 'hono';
import { ContactIdentityDirectory } from '../../src/identity/contact-directory';
import { TeamCoordinatorRepository } from '../../src/agent/team-coordinator/repository';
import { TeamPolicyStore } from '../../src/agent/team-coordinator/policy-store';
import { registerDashboardAuth } from '../../src/server/dashboard-auth';
import { registerTeamCoordinatorGrantRoutes } from '../../src/server/team-coordinator-grant-routes';

const id=()=>crypto.randomUUID();

test('verified owner can issue, revise, inspect and revoke a scoped grant through the authoritative policy store', async()=>{
  using db=new Database(':memory:');db.exec('PRAGMA foreign_keys=ON');
  const token=id(),now=Date.now();
  const workspaceId=id(),projectId=id(),objectiveId=id(),deniedProject=id(),deniedObjective=id();
  const scope={workspaceId,projectId,objectiveId},owner={workspaceId,actorId:id()};
  const authority={workspaceId,ownerId:owner.actorId,coordinatorId:id(),brandId:'qa-grant',transportAccountId:id()};
  const jid='12025550123@s.whatsapp.net',alias='123456@lid',identityEvidence=id(),consent=id(),memberId=id();
  const directory=new ContactIdentityDirectory({verifyEvidence:e=>e.brandId===authority.brandId&&e.primaryJid===jid&&e.relatedJid===alias&&e.evidenceRef===identityEvidence});
  try{
    const repo=new TeamCoordinatorRepository(db);repo.createProject(workspaceId,projectId);repo.createObjective(scope);
    repo.createProject(workspaceId,deniedProject);repo.createObjective({workspaceId,projectId:deniedProject,objectiveId:deniedObjective});
    const policy=new TeamPolicyStore(db,authority,directory);
    directory.observeAlias({brandId:authority.brandId,jid});directory.observeAlias({brandId:authority.brandId,jid:alias});
    directory.verifyAliasRelationship({brandId:authority.brandId,primaryJid:jid,relatedJid:alias,source:'provider_verified',evidenceRef:identityEvidence});
    policy.recordEnrollment({...owner,role:'owner'},{...scope,memberId,jid,intent:'grant',consentSource:consent,expectedRevision:0},now);
    const app=new Hono(),auth=registerDashboardAuth(app,token);
    registerTeamCoordinatorGrantRoutes(app,auth,{database:db,dashboardOwner:owner,policy,
      canManageProject:(s,tx)=>tx===db&&tx.inTransaction&&s.workspaceId===workspaceId&&s.actorId===owner.actorId&&s.projectId===projectId,
      currentPolicyRevision:()=>2,now:()=>now},c=>new URL(c.req.url).origin);
    const login=await app.request('/api/auth/session',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({token})});
    const cookie=login.headers.get('set-cookie')?.split(';')[0];
    if(!cookie)throw Error('Expected owner cookie');
    const base='/api/team-coordinator/v1/grants';
    const call=(path:string,body?:unknown,headers:Record<string,string>={cookie})=>app.request(base+path,{method:body===undefined?'GET':'POST',headers:{'content-type':'application/json',...headers},...(body===undefined?{}:{body:JSON.stringify(body)})});
    expect((await call('/status?projectId='+projectId,undefined,{authorization:'Bearer '+token})).status).toBe(401);
    expect((await call('/status?projectId='+deniedProject)).status).toBe(404);
    expect(await (await call('/status?projectId='+projectId)).json()).toEqual({available:true,projectId});
    const grant={projectId,objectiveId,grantId:id(),expectedRevision:0,memberIds:[memberId],actions:['ask'],purpose:'qa',mode:'shadow',maxActions:2,startsAt:now-1,endsAt:now+10000,policyRevision:2,approvedInstructionIds:[]};
    expect((await call('',grant,{authorization:'Bearer '+token})).status).toBe(401);
    expect((await call('',{...grant,projectId:deniedProject,objectiveId:deniedObjective})).status).toBe(404);
    expect((await call('',{...grant,actions:['send_anything']})).status).toBe(400);
    expect((await call('',{...grant,policyRevision:1})).status).toBe(409);
    expect((await call('',{...grant,endsAt:now})).status).toBe(409);
    expect((await call('',{...grant,memberIds:[id()]})).status).toBe(409);
    expect((await call('',grant,{cookie,origin:'https://untrusted.example'})).status).toBe(403);
    const created=await call('',grant);expect(created.status).toBe(201);expect(await created.json()).toMatchObject({grantId:grant.grantId,revision:1,mode:'shadow'});
    expect((await call('',grant)).status).toBe(409);
    expect((await call('',{...grant,expectedRevision:1,maxActions:3})).status).toBe(200);
    const query='?projectId='+projectId+'&objectiveId='+objectiveId;
    expect(await (await call(query)).json()).toMatchObject({items:[{grantId:grant.grantId,revision:2,maxActions:3}],nextCursor:null});
    expect((await call('/'+grant.grantId+'/revoke',{projectId,objectiveId,expectedRevision:1})).status).toBe(409);
    expect((await call('/'+grant.grantId+'/revoke',{projectId,objectiveId,expectedRevision:2})).status).toBe(200);
    expect(policy.readGrant(scope,grant.grantId)).toMatchObject({revision:3,revokedAt:now});
    expect((await call('',{...grant,expectedRevision:3})).status).toBe(409);
    const history=await call('/'+grant.grantId+'/history'+query);expect(history.status).toBe(200);
    expect((await history.json()).items.map((x:{revision:number})=>x.revision)).toEqual([1,2,3]);
    expect(db.query('SELECT count(*) AS n FROM tc_outbox').get()).toEqual({n:0});
  }finally{directory.close();}
});
