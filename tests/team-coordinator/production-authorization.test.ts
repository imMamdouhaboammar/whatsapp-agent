import {test,expect} from 'bun:test';
import {Database} from 'bun:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createFableWhatsAppAgent} from '../../src/index';
import {FakeSocketEvents} from '../fixtures/fake-socket-events';
import type {WhatsAppSocketPort} from '../../src/transport/whatsapp-socket';
import {isRecord} from '../../src/domain/sqlite-values';
import {TeamCoordinatorRepository} from '../../src/agent/team-coordinator/repository';

async function field(response:Response,key:string):Promise<string>{
 const value:unknown=await response.json();
 if(!isRecord(value)||typeof value[key]!=='string')throw Error('Expected string field '+key);
 return value[key];
}
test('normal host binds authenticated provider account, verifies participant consent, grants and revocation without sending',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'tc-production-auth-')),token=crypto.randomUUID();
 const account='12025550100@s.whatsapp.net',phone='12025550123@s.whatsapp.net',lid='123456789@lid';
 let ev=new FakeSocketEvents(),sends=0,accountJid=account;
 const options={dataDir:dir,autoConnect:false,runtimeProfile:'CORE_MINIMAL',dashboardToken:token,
  baileys:{socketFactory:():WhatsAppSocketPort=>({ev,user:{id:accountJid},authState:{creds:{registered:true}},
   end:async()=>{},sendMessage:async()=>{sends++;throw Error('Unexpected send')},sendPresenceUpdate:async()=>{},requestPairingCode:async()=>{throw Error('Unexpected pairing')},
   signalRepository:{lidMapping:{getPNForLID:async value=>value===lid?phone:null,getLIDForPN:async value=>value===phone?lid:null}}}),
   authStateFactory:async()=>({state:{creds:{registered:true}},saveCreds:async()=>{}}),versionProvider:async()=>({version:[2,3000,0] as [number,number,number]})}};
 let agent=await createFableWhatsAppAgent(options);
 const stop=async()=>{agent.burstAccumulator.destroy();try{await agent.shutdown();}finally{agent.unregisterLifecycle()}};
 const login=async()=>{const res=await agent.app.request('/api/auth/session',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({token})});expect(res.status).toBe(200);const cookie=res.headers.get('set-cookie')?.split(';')[0];if(!cookie)throw Error('Expected owner cookie');return {cookie}};
 const base='/api/team-coordinator/v1';
 let headers=await login();
 const post=(path:string,body:unknown,h:Record<string,string>=headers)=>agent.app.request(base+path,{method:'POST',headers:{'content-type':'application/json',...h},body:JSON.stringify(body)});
 const get=(path:string)=>agent.app.request(base+path,{headers});
 const client=()=>{if(!agent.whatsappClient)throw Error('Expected provider client');return agent.whatsappClient};
 const connect=async()=>{await client().start();await ev.emit('connection.update',{connection:'open'})};
 const event=async(id:string,text:string,remote=phone,alt?:string)=>ev.emit('messages.upsert',{type:'notify',messages:[{key:{id,remoteJid:remote,fromMe:false,remoteJidAlt:alt},messageTimestamp:Math.floor(Date.now()/1000),message:{conversation:text}}]});
 try{
  expect((await post('/host/setup',{confirm:true})).status).toBe(201);
  await stop();ev=new FakeSocketEvents();agent=await createFableWhatsAppAgent(options);headers=await login();
  const context={workspaceId:await field(await get('/context'),'workspaceId')};
  const project={id:await field(await post('/host/projects',{name:'Authorization QA',requestId:crypto.randomUUID()}),'id')};
  const scope={workspaceId:context.workspaceId,projectId:project.id,objectiveId:crypto.randomUUID()};
  expect((await post('/host/transport/bind',{confirm:true})).status).toBe(503);
  await connect();
  expect((await post('/host/transport/bind',{confirm:true},{authorization:'Bearer '+token})).status).toBe(401);
  expect((await post('/host/transport/bind',{confirm:true})).status).toBe(200);
  const pending={enrollmentId:await field(await post('/enrollment-requests',{projectId:project.id,displayName:'QA participant',phone:'+12025550123',role:'QA',zone:'UTC'}),'enrollmentId')};
  const challengePath='/host/consent/challenge', challengeInput={projectId:project.id,enrollmentId:pending.enrollmentId};
  expect((await post(challengePath,challengeInput)).status).toBe(409);
  const faultDb=new Database(join(dir,'fable_whatsapp.db'));
  try{
   faultDb.exec("CREATE TRIGGER qa_receipt_failure BEFORE INSERT ON tc_host_provider_events BEGIN SELECT RAISE(ABORT,'qa receipt failure'); END");
   await event('failed-identity-probe','TC-ID',lid,phone);
   expect((await post(challengePath,challengeInput)).status).toBe(409);
   faultDb.exec('DROP TRIGGER qa_receipt_failure');
  }finally{faultDb.close()}
  await event('identity-probe','TC-ID',lid,phone);
  const other={id:await field(await post('/host/projects',{name:'Other project',requestId:crypto.randomUUID()}),'id')};
  expect((await post(challengePath,{...challengeInput,projectId:other.id})).status).toBe(404);
  expect((await post(challengePath,challengeInput,{...headers,origin:'https://wrong.example'})).status).toBe(403);
  const expiring={token:await field(await post(challengePath,challengeInput),'token')};
  const clockDb=new Database(join(dir,'fable_whatsapp.db'));
  try{clockDb.query('UPDATE tc_host_consent_challenges SET expires_at=? WHERE consumed_at IS NULL').run(Date.now()-1)}finally{clockDb.close()}
  await event('expired-consent','TC-CONSENT '+expiring.token+' GRANT',lid,phone);
  expect(await (await get('/enrollment-requests?projectId='+project.id)).json()).toMatchObject({items:[{status:'pending_consent'}]});
  const issued=await post(challengePath,challengeInput);
  expect(issued.status).toBe(201);
  const challenge={token:await field(issued,'token')};
  expect(challenge.token).toMatch(/^[a-f0-9]{64}$/);
  const command='TC-CONSENT '+challenge.token+' GRANT';
  await event('wrong-participant',command,'12025550124@s.whatsapp.net');
  expect(await (await get('/enrollment-requests?projectId='+project.id)).json()).toMatchObject({items:[{status:'pending_consent'}]});
  await event('valid-consent',command,lid,phone);
  expect(await (await get('/enrollment-requests?projectId='+project.id)).json()).toMatchObject({items:[{status:'enrolled'}]});
  await event('valid-consent',command,lid,phone);
  const db=new Database(join(dir,'fable_whatsapp.db'));db.exec('PRAGMA foreign_keys=ON');
  let memberId:string;
  try{
   expect(db.query('SELECT count(*) AS n FROM tc_contact_consent_evidence').get()).toEqual({n:1});
   const member=db.query<{member_id:string},[]>('SELECT member_id FROM tc_enrollments').get();
   if(!member)throw Error('Expected member');
   memberId=member.member_id;
   new TeamCoordinatorRepository(db).createObjective(scope); // inert objective reservation, not activation
  }finally{db.close()}
  expect((await get('/grants/status?projectId='+project.id)).status).toBe(503);
  expect((await post('/host/policy',{projectId:project.id,mode:'shadow',expectedRevision:0})).status).toBe(200);
  expect((await get('/grants/status?projectId='+project.id)).status).toBe(200);
  const grant={projectId:project.id,objectiveId:scope.objectiveId,grantId:crypto.randomUUID(),expectedRevision:0,memberIds:[memberId],actions:['ask'],purpose:'qa',mode:'shadow',maxActions:2,startsAt:Date.now()-1000,endsAt:Date.now()+60000,policyRevision:1,approvedInstructionIds:[]};
  expect((await get('/host/participants?projectId='+project.id)).status).toBe(200);
  expect(await (await get('/host/participants?projectId='+project.id)).json()).toMatchObject({items:[{memberId,eligible:true}]});
  expect((await post('/grants',grant)).status).toBe(201);
  const inspection='/grants/'+grant.grantId+'/eligibility?projectId='+project.id+'&objectiveId='+scope.objectiveId;
  expect(await (await get(inspection)).json()).toMatchObject({eligible:false,reason:'live_effects_disabled',grantValid:true});
  const concurrent=await Promise.all([post('/grants',{...grant,expectedRevision:1,maxActions:3}),post('/grants',{...grant,expectedRevision:1,maxActions:4})]);
  expect(concurrent.map(r=>r.status).toSorted((a,b)=>a-b)).toEqual([200,409]);
  await event('participant-revocation','TC-REVOKE '+pending.enrollmentId,lid,phone);
  expect(await (await get('/enrollment-requests?projectId='+project.id)).json()).toMatchObject({items:[{status:'revoked'}]});
  expect((await post('/grants',{...grant,expectedRevision:2})).status).toBe(409);
  expect(await (await get(inspection)).json()).toMatchObject({eligible:false,reason:'consent_revoked',grantValid:false});
  await stop();ev=new FakeSocketEvents();agent=await createFableWhatsAppAgent(options);headers=await login();
  await connect();
  expect((await post('/grants',{...grant,expectedRevision:2})).status).toBe(409);
  await client().disconnect(false);accountJid='12025550199@s.whatsapp.net';ev=new FakeSocketEvents();await connect();
  expect((await post('/host/transport/bind',{confirm:true})).status).toBe(409);
  expect((await get('/grants/status?projectId='+project.id)).status).toBe(503);
  const check=new Database(join(dir,'fable_whatsapp.db'),{readonly:true});
  try{expect(check.query('SELECT count(*) AS n FROM tc_outbox').get()).toEqual({n:0});expect(check.query('SELECT count(*) AS n FROM tc_contact_consent_evidence').get()).toEqual({n:2});}finally{check.close()}
  expect(sends).toBe(0);
 }finally{await stop();rmSync(dir,{recursive:true,force:true})}
},30000);
