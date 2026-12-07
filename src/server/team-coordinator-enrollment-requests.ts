import type {Context,Hono} from 'hono';
import {readRequestBodyTextWithCap} from '../agent/media-bounds';
import {ContactOnboardingService} from '../agent/team-coordinator/executive/enrollment';
import {isTeamCoordinatorId} from '../agent/team-coordinator/contracts';
import {isRecord,sqliteTransaction} from '../domain/sqlite-values';
import type {TeamCoordinatorDigestRoutes} from './team-coordinator-routes';
export interface ProjectEnrollmentConfig extends TeamCoordinatorDigestRoutes {canManageProject:TeamCoordinatorDigestRoutes['canReadProject']}
const base='/api/team-coordinator/v1/enrollment-requests';
const text=(v:unknown,max:number):v is string=>typeof v==='string'&&v.trim().length>0&&v.length<=max;
const zone=(v:unknown):v is string=>{if(!text(v,100))return false;try{return Boolean(new Intl.DateTimeFormat('en',{timeZone:v}).resolvedOptions().timeZone)}catch{return false}};
async function readBody(c:Context):Promise<unknown>{
 if(!/^application\/json(?:\s*;|\s*$)/i.test(c.req.header('content-type')??''))return undefined;
 try{return JSON.parse(await readRequestBodyTextWithCap(c.req.raw,2048)) as unknown}catch{return undefined}
}
export function registerProjectEnrollmentRequests(app:Hono,auth:(c:Context)=>boolean,config?:ProjectEnrollmentConfig,effectiveOrigin?:(c:Context)=>string){
 const db=config?.database,owner=config?.dashboardOwner;
 const service=db&&owner&&isTeamCoordinatorId(owner.workspaceId)&&isTeamCoordinatorId(owner.actorId)?new ContactOnboardingService(db):undefined;
 const guard=(c:Context)=>{c.header('Cache-Control','no-store');return !service?c.json({error:'ENROLLMENT_UNAVAILABLE'},503):!auth(c)?c.json({error:'OWNER_AUTH_REQUIRED'},401):undefined};
 const mutationGuard=(c:Context)=>{
  const origin=c.req.header('origin'),site=c.req.header('sec-fetch-site');
  return effectiveOrigin&&((origin&&origin!==effectiveOrigin(c))||(site&&site!=='same-origin'&&site!=='none'))?c.json({error:'CROSS_ORIGIN_FORBIDDEN'},403):undefined;
 };
 const allowed=(projectId:string,manage:boolean)=>!!(db&&owner&&config&&Object.is(config.canReadProject({...owner,projectId},db),true)&&(!manage||Object.is(config.canManageProject({...owner,projectId},db),true))&&db.query('SELECT 1 FROM tc_projects WHERE workspace_id=? AND project_id=?').get(owner.workspaceId,projectId));
 app.get(base,c=>{
  const denied=guard(c);if(denied||!db||!owner||!service)return denied??c.json({error:'ENROLLMENT_UNAVAILABLE'},503);
  const q=new URL(c.req.url).searchParams,p=q.get('projectId'),after=q.get('after');
  if(!isTeamCoordinatorId(p)||(after!==null&&!isTeamCoordinatorId(after))||q.size!==(after===null?1:2))return c.json({error:'INVALID_REQUEST'},400);
  try{
   const result=sqliteTransaction(db,'deferred',()=>{
    if(!allowed(p,false))return undefined;
    const rows=db.query<{id:string},[string,string,string]>('SELECT enrollment_id AS id FROM tc_contact_enrollments WHERE workspace_id=? AND project_id=? AND enrollment_id>? ORDER BY enrollment_id LIMIT 21').all(owner.workspaceId,p,after??'');
    return {items:rows.slice(0,20).map(row=>{const item=service.getEnrollment(owner.workspaceId,row.id);if(!item)throw Error('Enrollment missing');return item;}),nextCursor:rows.length>20?rows[19]?.id??null:null};
   });
   return result?c.json(result):c.json({error:'PROJECT_NOT_FOUND'},404);
  }catch{return c.json({error:'ENROLLMENT_UNAVAILABLE'},503);}
 });
 app.post(base,async c=>{
  const denied=guard(c);if(denied||!db||!owner||!service)return denied??c.json({error:'ENROLLMENT_UNAVAILABLE'},503);
  const forbidden=mutationGuard(c);if(forbidden)return forbidden;
  const body=await readBody(c);if(!auth(c))return c.json({error:'OWNER_AUTH_REQUIRED'},401);
  if(!isRecord(body)||Object.keys(body).length!==5||!isTeamCoordinatorId(body.projectId)||!text(body.displayName,120)||!text(body.role,80)||!zone(body.zone)||typeof body.phone!=='string'||!/^\+[1-9]\d{7,14}$/.test(body.phone))return c.json({error:'INVALID_REQUEST'},400);
  const {projectId,displayName,role,phone}=body,timezone=body.zone;
  try{
   const result=sqliteTransaction(db,'immediate',()=>{
    if(!allowed(projectId,true))return {status:404 as const};
    if(db.query('SELECT 1 FROM tc_contact_enrollments WHERE workspace_id=? AND project_id=? AND e164=?').get(owner.workspaceId,projectId,phone))return {status:409 as const};
    return {status:201 as const,item:service.proposeEnrollment({workspaceId:owner.workspaceId,projectId,displayName,role,rawPhoneOrCard:phone,zone:timezone})};
   });
   return result.status===201?c.json(result.item,201):c.json({error:result.status===409?'ENROLLMENT_EXISTS':'PROJECT_NOT_FOUND'},result.status);
  }catch{return c.json({error:'ENROLLMENT_UNAVAILABLE'},503);}
 });
 app.post(base+'/:id/cancel',async c=>{
  const denied=guard(c);if(denied||!db||!owner||!service)return denied??c.json({error:'ENROLLMENT_UNAVAILABLE'},503);
  const forbidden=mutationGuard(c);if(forbidden)return forbidden;
  const id=c.req.param('id'),body=await readBody(c);if(!auth(c))return c.json({error:'OWNER_AUTH_REQUIRED'},401);
  if(!isTeamCoordinatorId(id)||!isRecord(body)||Object.keys(body).length!==1||!isTeamCoordinatorId(body.projectId))return c.json({error:'INVALID_REQUEST'},400);
  const {projectId}=body;
  try{
   const result=sqliteTransaction(db,'immediate',()=>{
    if(!allowed(projectId,true))return 404;
    const item=service.getEnrollment(owner.workspaceId,id);
    if(!item||item.projectId!==projectId)return 404;
    if(item.status!=='pending_consent')return 409;
    service.recordConsent({workspaceId:owner.workspaceId,enrollmentId:id,decision:'revoked'});return 200;
   });
   return result===200?c.json({ok:true,id}):c.json({error:result===409?'ENROLLMENT_NOT_PENDING':'PROJECT_NOT_FOUND'},result);
  }catch{return c.json({error:'ENROLLMENT_UNAVAILABLE'},503);}
 });
}
