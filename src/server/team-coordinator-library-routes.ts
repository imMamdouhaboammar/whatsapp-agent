import type {Context,Hono} from 'hono';
import {isTeamCoordinatorId} from '../agent/team-coordinator/contracts';
import {ExecutiveMemoryRepository} from '../agent/team-coordinator/learning/repository';
import {PlaybookRepository} from '../agent/team-coordinator/playbooks/repository';
import {ExecutiveRoomBindingStore} from '../agent/team-coordinator/executive/room-binding';
import {isRecord,sqliteTransaction} from '../domain/sqlite-values';
import type {TeamCoordinatorDigestRoutes} from './team-coordinator-routes';

export interface ProjectLibraryConfig extends TeamCoordinatorDigestRoutes {
  canManageProject:TeamCoordinatorDigestRoutes['canReadProject'];
  /** Only a host-owned authenticated transport membership reader; never browser-provided member lists. */
  readRoomMembers?:(roomId:string)=>Promise<readonly string[]>;
}
const base='/api/team-coordinator/v1/libraries';
const roomIdValid=(value:string)=>/^[0-9]{5,20}(?:-[0-9]{1,20})?@g\.us$/.test(value);
const revision=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=1;
export function registerProjectLibraryRoutes(app:Hono,authenticated:(c:Context)=>boolean,config?:ProjectLibraryConfig){
 const db=config?.database, owner=config?.dashboardOwner;
 const enabled=!!(db&&owner&&isTeamCoordinatorId(owner.workspaceId)&&isTeamCoordinatorId(owner.actorId));
 const memory=enabled&&db?new ExecutiveMemoryRepository(db):undefined;
 const playbooks=enabled&&db?new PlaybookRepository(db):undefined;
 const rooms=enabled&&db?new ExecutiveRoomBindingStore(db):undefined;
 const guard=(c:Context)=>{
  c.header('Cache-Control','no-store');
  if(!enabled)return c.json({error:'LIBRARY_UNAVAILABLE'},503);
  if(!authenticated(c))return c.json({error:'OWNER_AUTH_REQUIRED'},401);
  return undefined;
 };
 const projectAllowed=(projectId:string,manage=false)=>{
  if(!db||!owner||!config||!isTeamCoordinatorId(projectId))return false;
  const scope={...owner,projectId};
  return Object.is(config.canReadProject(scope,db),true)&&(!manage||Object.is(config.canManageProject(scope,db),true))
    && !!db.query('SELECT 1 FROM tc_projects WHERE workspace_id=? AND project_id=?').get(owner.workspaceId,projectId);
 };
 for(const kind of ['memories','playbooks'] as const){
  app.get(base+'/'+kind,c=>{
   const denied=guard(c);if(denied||!db||!owner||!memory||!playbooks)return denied??c.json({error:'LIBRARY_UNAVAILABLE'},503);
   const query=new URL(c.req.url).searchParams,projectId=query.get('projectId'),after=query.get('after');
   if(!isTeamCoordinatorId(projectId)||(after!==null&&!isTeamCoordinatorId(after))||query.size!==(after===null?1:2))return c.json({error:'INVALID_LIBRARY_QUERY'},400);
   try{
    const result=sqliteTransaction(db,'deferred',()=>{
     if(!projectAllowed(projectId))return undefined;
     const rows=kind==='memories'?db.query<{id:string},[string,string,string]>("SELECT memory_id AS id FROM tc_memory_items WHERE workspace_id=? AND project_id=? AND memory_id>? AND status='active' ORDER BY memory_id LIMIT 21").all(owner.workspaceId,projectId,after??''):
      db.query<{id:string;activeRevision:number},[string,string,string,string]>("SELECT playbook_id AS id,active_revision AS activeRevision FROM tc_playbooks WHERE workspace_id=? AND project_id=? AND owner_principal_id=? AND playbook_id>? AND lifecycle='published' ORDER BY playbook_id LIMIT 21").all(owner.workspaceId,projectId,owner.actorId,after??'');
     const items=rows.slice(0,20).map(row=>{
      if(kind==='memories'){
       const m=memory.getMemory(owner.workspaceId,row.id);if(!m)throw Error('Missing memory');
       return {memoryId:m.memoryId,kind:m.kind,normalizedKey:m.normalizedKey,content:m.content,revision:m.revision,status:m.status};
      }
      const p=playbooks.getRevision(owner.workspaceId,row.id,'activeRevision' in row?Number(row.activeRevision):0);if(!p)throw Error('Missing playbook');
      return {playbookId:p.playbookId,slug:p.slug,activeRevision:p.revision,lifecycle:p.lifecycle,stepCount:p.steps.length};
     });
     return {items,nextCursor:rows.length>20?rows[19]?.id??null:null};
    });
    return result?c.json(result):c.json({error:'LIBRARY_NOT_FOUND'},404);
   }catch{return c.json({error:'LIBRARY_UNAVAILABLE'},503);}
  });
  app.post(base+'/'+kind+'/:id/revoke',async c=>{
   const denied=guard(c);if(denied||!db||!owner||!memory||!playbooks)return denied??c.json({error:'LIBRARY_UNAVAILABLE'},503);
   const id=c.req.param('id'),body:unknown=await c.req.json().catch(()=>null);
   if(!isTeamCoordinatorId(id)||!isRecord(body)||Object.keys(body).length!==2||!isTeamCoordinatorId(body.projectId)||!revision(body.expectedRevision))return c.json({error:'INVALID_LIBRARY_REQUEST'},400);
   const {projectId,expectedRevision}=body;
   try{
    const status=sqliteTransaction(db,'immediate',()=>{
     if(!projectAllowed(projectId,true))return 404;
     if(kind==='memories'){
      const item=memory.getMemory(owner.workspaceId,id);
      if(!item||item.projectId!==projectId)return 404;
      if(item.status!=='active'||item.revision!==expectedRevision)return 409;
      memory.revokeMemory({workspaceId:owner.workspaceId,memoryId:id,expectedRevision,actorId:owner.actorId});
     }else{
      const item=db.query<{active_revision:number;lifecycle:string},[string,string,string,string]>('SELECT active_revision,lifecycle FROM tc_playbooks WHERE workspace_id=? AND project_id=? AND playbook_id=? AND owner_principal_id=?').get(owner.workspaceId,projectId,id,owner.actorId);
      if(!item)return 404;
      if(item.lifecycle!=='published'||item.active_revision!==expectedRevision)return 409;
      playbooks.revokePlaybook({workspaceId:owner.workspaceId,playbookId:id,actorId:owner.actorId});
     }
     return 200;
    });
    return status===200?c.json({ok:true,id}):status===409?c.json({error:'LIBRARY_REVISION_CONFLICT'},409):c.json({error:'LIBRARY_NOT_FOUND'},404);
   }catch{return c.json({error:'LIBRARY_UNAVAILABLE'},503);}
  });
 }
 app.get(base+'/rooms',c=>{
  const denied=guard(c);if(denied||!db||!owner)return denied??c.json({error:'LIBRARY_UNAVAILABLE'},503);
  const params=new URL(c.req.url).searchParams,after=params.get('after');
  if(params.size!==(after===null?0:1)||(after!==null&&!roomIdValid(after)))return c.json({error:'INVALID_LIBRARY_QUERY'},400);
  try{
   const rows=db.query<{roomId:string;status:string;bindingRevision:number;membershipEpoch:number},[string,string,string]>('SELECT room_id AS roomId,status,binding_revision AS bindingRevision,membership_epoch AS membershipEpoch FROM tc_executive_rooms WHERE workspace_id=? AND owner_principal_id=? AND room_id>? ORDER BY room_id LIMIT 21').all(owner.workspaceId,owner.actorId,after??'');
   return c.json({items:rows.slice(0,20),nextCursor:rows.length>20?rows[19]?.roomId??null:null,canReverify:!!config?.readRoomMembers});
  }catch{return c.json({error:'LIBRARY_UNAVAILABLE'},503);}
 });
 for(const action of ['reverify','revoke'] as const){
  app.post(base+'/rooms/:id/'+action,async c=>{
   const denied=guard(c);if(denied||!db||!owner||!rooms)return denied??c.json({error:'LIBRARY_UNAVAILABLE'},503);
   const roomId=c.req.param('id')??'',body:unknown=await c.req.json().catch(()=>null);
   if(!roomIdValid(roomId)||!isRecord(body)||Object.keys(body).length!==2||!revision(body.bindingRevision)||!revision(body.membershipEpoch))return c.json({error:'INVALID_ROOM_REQUEST'},400);
   const binding=rooms.getBinding(owner.workspaceId,roomId);
   if(!binding||binding.ownerPrincipalId!==owner.actorId)return c.json({error:'ROOM_NOT_FOUND'},404);
   if(binding.status==='revoked'||binding.bindingRevision!==body.bindingRevision||binding.membershipEpoch!==body.membershipEpoch)return c.json({error:'ROOM_REVISION_CONFLICT'},409);
   try{
    const readRoomMembers=config?.readRoomMembers;
    if(action==='reverify'&&!readRoomMembers)return c.json({error:'ROOM_VERIFIER_UNAVAILABLE'},503);
    const members=action==='reverify'&&readRoomMembers?await readRoomMembers(roomId):undefined;
    // Recheck scope/counters after the asynchronous provider read.
    if(!authenticated(c))return c.json({error:'OWNER_AUTH_REQUIRED'},401);
    const status=sqliteTransaction(db,'immediate',()=>{
     const current=rooms.getBinding(owner.workspaceId,roomId);
     if(!current||current.ownerPrincipalId!==owner.actorId||current.status==='revoked'||current.bindingRevision!==binding.bindingRevision||current.membershipEpoch!==binding.membershipEpoch)return undefined;
     if(action==='revoke'){rooms.revokeRoom({workspaceId:owner.workspaceId,roomId,actorId:owner.actorId,reason:'owner_revoked'});return 'revoked';}
     if(!members)return undefined;
     return rooms.verifyRoom({workspaceId:owner.workspaceId,roomId,memberJids:members}).status;
    });
    return status?c.json({ok:true,roomId,status}):c.json({error:'ROOM_REVISION_CONFLICT'},409);
   }catch{return c.json({error:'LIBRARY_UNAVAILABLE'},503);}
  });
 }
}
