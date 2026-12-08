import type { Context, Hono } from 'hono';
import type { Database } from 'bun:sqlite';
import { isEpochMillis, isTeamCoordinatorId, type TaskScope } from '../agent/team-coordinator/contracts';
import { isRevision, isTeamAction, isTeamMode, type Grant, type GrantCommand, type TeamPolicyStore } from '../agent/team-coordinator/policy-store';
import { isRecord, sqliteTransaction } from '../domain/sqlite-values';
import { readRequestBodyTextWithCap } from '../agent/media-bounds';
import type { DashboardAuth } from './dashboard-auth';
import type { TeamCoordinatorDigestRoutes } from './team-coordinator-routes';

export interface TeamCoordinatorGrantRoutes {
  database: Database;
  dashboardOwner: TeamCoordinatorDigestRoutes['dashboardOwner'];
  policy: TeamPolicyStore;
  canManageProject: TeamCoordinatorDigestRoutes['canReadProject'];
  currentPolicyRevision: (scope: TaskScope, db: Database) => number | null;
  canApproveInstructions?: (scope: TaskScope, ids: readonly string[], db: Database) => boolean;
  now?: () => number;
  isAvailable?: (projectId:string, db:Database)=>boolean;
  inspectGrant?: (grant:Grant,db:Database)=>{eligible:false;grantValid:boolean;reason:string;liveEffects:false};
  canIssueGrant?: (input:GrantCommand, db:Database)=>boolean;
}

const base='/api/team-coordinator/v1/grants';
const keys=(value:Record<string,unknown>,expected:readonly string[])=>Object.keys(value).length===expected.length&&expected.every(key=>Object.hasOwn(value,key));
const list=<T>(value:unknown,valid:(item:unknown)=>item is T,min:number):value is T[]=>Array.isArray(value)&&value.length>=min&&value.length<=100&&value.every(valid)&&new Set(value).size===value.length;

async function body(c:Context):Promise<unknown>{
  if(!/^application\/json(?:\s*;|\s*$)/i.test(c.req.header('content-type')??''))return undefined;
  try{return JSON.parse(await readRequestBodyTextWithCap(c.req.raw,16384)) as unknown;}catch{return undefined;}
}

function parseGrant(value:unknown,workspaceId:string):GrantCommand|undefined{
  if(!isRecord(value)||!keys(value,['projectId','objectiveId','grantId','expectedRevision','memberIds','actions','purpose','mode','maxActions','startsAt','endsAt','policyRevision','approvedInstructionIds'])
    ||!isTeamCoordinatorId(value.projectId)||!isTeamCoordinatorId(value.objectiveId)||!isTeamCoordinatorId(value.grantId)
    ||!isRevision(value.expectedRevision)||!list(value.memberIds,isTeamCoordinatorId,1)||!list(value.actions,isTeamAction,1)
    ||!isTeamMode(value.mode)||typeof value.purpose!=='string'||!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(value.purpose)
    ||!isRevision(value.maxActions)||value.maxActions<1||value.maxActions>100||!isEpochMillis(value.startsAt)||!isEpochMillis(value.endsAt)||value.startsAt>=value.endsAt
    ||!isRevision(value.policyRevision)||!list(value.approvedInstructionIds,isTeamCoordinatorId,0))return undefined;
  return {workspaceId,projectId:value.projectId,objectiveId:value.objectiveId,grantId:value.grantId,expectedRevision:value.expectedRevision,
    memberIds:value.memberIds,actions:value.actions,purpose:value.purpose,mode:value.mode,maxActions:value.maxActions,
    startsAt:value.startsAt,endsAt:value.endsAt,policyRevision:value.policyRevision,approvedInstructionIds:value.approvedInstructionIds};
}

export function registerTeamCoordinatorGrantRoutes(app:Hono,auth:DashboardAuth,configuration:TeamCoordinatorGrantRoutes|(()=>TeamCoordinatorGrantRoutes|undefined)|undefined,effectiveOrigin:(c:Context)=>string):void{
  const resolve=(c:Context)=>{
    if(auth.browserSessionEpoch(c)===undefined)return undefined;
    try{return typeof configuration==='function'?configuration():configuration;}catch{return undefined;}
  };
  const guard=(c:Context,config:TeamCoordinatorGrantRoutes|undefined,mutation=false)=>{
    c.header('Cache-Control','no-store');
    if(auth.browserSessionEpoch(c)===undefined)return c.json({error:'OWNER_AUTH_REQUIRED'},401);
    if(!config||!config.policy.usesDatabase(config.database)||config.policy.authority.workspaceId!==config.dashboardOwner.workspaceId
      ||config.policy.authority.ownerId!==config.dashboardOwner.actorId)return c.json({error:'GRANT_MANAGEMENT_UNAVAILABLE'},503);
    const origin=c.req.header('origin'),site=c.req.header('sec-fetch-site');
    if(mutation&&((origin&&origin!==effectiveOrigin(c))||(site&&site!=='same-origin'&&site!=='none')))return c.json({error:'CROSS_ORIGIN_FORBIDDEN'},403);
    return undefined;
  };
  const allowed=(config:TeamCoordinatorGrantRoutes,scope:TaskScope)=>Boolean(Object.is(config.canManageProject({...config.dashboardOwner,projectId:scope.projectId},config.database),true)
    &&config.database.query('SELECT 1 FROM tc_objectives WHERE workspace_id=? AND project_id=? AND objective_id=?').get(scope.workspaceId,scope.projectId,scope.objectiveId));
  const principal=(config:TeamCoordinatorGrantRoutes)=>({...config.dashboardOwner,role:'owner' as const});
  const clock=(config:TeamCoordinatorGrantRoutes)=>config.now?.()??Date.now();

  app.get(base+'/status',c=>{
    const config=resolve(c),denied=guard(c,config);if(denied||!config)return denied??c.json({error:'GRANT_MANAGEMENT_UNAVAILABLE'},503);
    const q=new URL(c.req.url).searchParams,projectId=q.get('projectId');
    if(!isTeamCoordinatorId(projectId)||q.size!==1)return c.json({error:'INVALID_GRANT_QUERY'},400);
    try{
      const status=sqliteTransaction(config.database,'deferred',()=>{
        if(!Object.is(config.canManageProject({...config.dashboardOwner,projectId},config.database),true))return 404;
        return config.isAvailable&&!Object.is(config.isAvailable(projectId,config.database),true)?503:200;
      });
      return status===200?c.json({available:true,projectId}):c.json({error:status===404?'GRANT_SCOPE_NOT_FOUND':'GRANT_MANAGEMENT_UNAVAILABLE'},status);
    }catch{return c.json({error:'GRANT_MANAGEMENT_UNAVAILABLE'},503);}
  });

  app.get(base,c=>{
    const config=resolve(c),denied=guard(c,config);if(denied||!config)return denied??c.json({error:'GRANT_MANAGEMENT_UNAVAILABLE'},503);
    const q=new URL(c.req.url).searchParams,projectId=q.get('projectId'),objectiveId=q.get('objectiveId'),after=q.get('after');
    if(!isTeamCoordinatorId(projectId)||!isTeamCoordinatorId(objectiveId)||(after!==null&&!isTeamCoordinatorId(after))||q.size!==(after===null?2:3))return c.json({error:'INVALID_GRANT_QUERY'},400);
    const scope={workspaceId:config.dashboardOwner.workspaceId,projectId,objectiveId};
    try{
      const page=sqliteTransaction(config.database,'deferred',()=>{
        if(!allowed(config,scope))return undefined;
        const rows=config.database.query<{id:string},[string,string,string,string]>('SELECT DISTINCT grant_id AS id FROM tc_grants WHERE workspace_id=? AND project_id=? AND objective_id=? AND grant_id>? ORDER BY grant_id LIMIT 21').all(scope.workspaceId,projectId,objectiveId,after??'');
        const revision=config.currentPolicyRevision(scope,config.database);
        return {currentPolicyRevision:isRevision(revision)?revision:null,items:rows.slice(0,20).map(row=>{const item=config.policy.readGrant(scope,row.id);if(!item)throw Error('Grant missing');return item;}),nextCursor:rows.length>20?rows[19]?.id??null:null};
      });
      return page?c.json(page):c.json({error:'GRANT_SCOPE_NOT_FOUND'},404);
    }catch{return c.json({error:'GRANT_MANAGEMENT_UNAVAILABLE'},503);}
  });

  app.post(base,async c=>{
    const config=resolve(c),denied=guard(c,config,true);if(denied||!config)return denied??c.json({error:'GRANT_MANAGEMENT_UNAVAILABLE'},503);
    const value=parseGrant(await body(c),config.dashboardOwner.workspaceId);
    if(auth.browserSessionEpoch(c)===undefined)return c.json({error:'OWNER_AUTH_REQUIRED'},401);
    if(!value)return c.json({error:'INVALID_GRANT_REQUEST'},400);
    if(resolve(c)?.policy!==config.policy)return c.json({error:'GRANT_MANAGEMENT_UNAVAILABLE'},503);
    try{
      const result=sqliteTransaction(config.database,'immediate',()=>{
        if(!allowed(config,value))return {status:404 as const};
        const current=config.policy.readGrant(value,value.grantId);
        if((current?.revision??0)!==value.expectedRevision||(current&&current.revokedAt!==null)||clock(config)>=value.endsAt
          ||config.currentPolicyRevision(value,config.database)!==value.policyRevision
          ||(config.canIssueGrant&&!Object.is(config.canIssueGrant(value,config.database),true))
          ||(value.approvedInstructionIds.length>0&&config.canApproveInstructions?.(value,value.approvedInstructionIds,config.database)!==true))return {status:409 as const};
        try{return {status:current?200 as const:201 as const,item:config.policy.issueGrant(principal(config),value)};}
        catch(error){if(error instanceof Error&&(error.message==='Grant includes member without active enrollment'||error.message==='Grant requires current verified enrollment'))return {status:409 as const};throw error;}
      });
      if(result.status===200||result.status===201)return c.json(result.item,result.status);
      return c.json({error:result.status===404?'GRANT_SCOPE_NOT_FOUND':'GRANT_CONFLICT'},result.status);
    }catch{return c.json({error:'GRANT_MANAGEMENT_UNAVAILABLE'},503);}
  });

  app.post(base+'/:id/revoke',async c=>{
    const config=resolve(c),denied=guard(c,config,true);if(denied||!config)return denied??c.json({error:'GRANT_MANAGEMENT_UNAVAILABLE'},503);
    const id=c.req.param('id'),value=await body(c);
    if(auth.browserSessionEpoch(c)===undefined)return c.json({error:'OWNER_AUTH_REQUIRED'},401);
    if(!isTeamCoordinatorId(id)||!isRecord(value)||!keys(value,['projectId','objectiveId','expectedRevision'])||!isTeamCoordinatorId(value.projectId)||!isTeamCoordinatorId(value.objectiveId)||!isRevision(value.expectedRevision))return c.json({error:'INVALID_GRANT_REQUEST'},400);
    if(resolve(c)?.policy!==config.policy)return c.json({error:'GRANT_MANAGEMENT_UNAVAILABLE'},503);
    const scope={workspaceId:config.dashboardOwner.workspaceId,projectId:value.projectId,objectiveId:value.objectiveId},expected=value.expectedRevision;
    try{
      const result=sqliteTransaction(config.database,'immediate',()=>{
        if(!allowed(config,scope))return {status:404 as const};
        const current=config.policy.readGrant(scope,id);
        if(!current)return {status:404 as const};
        if(current.revision!==expected||current.revokedAt!==null)return {status:409 as const};
        return {status:200 as const,item:config.policy.revokeGrant(principal(config),scope,id,expected,clock(config))};
      });
      return result.status===200?c.json(result.item):c.json({error:result.status===404?'GRANT_SCOPE_NOT_FOUND':'GRANT_CONFLICT'},result.status);
    }catch{return c.json({error:'GRANT_MANAGEMENT_UNAVAILABLE'},503);}
  });

  app.get(base+'/:id/eligibility',c=>{
    const config=resolve(c),denied=guard(c,config);
    if(denied||!config?.inspectGrant)return denied??c.json({error:'GRANT_INSPECTION_UNAVAILABLE'},503);
    const id=c.req.param('id'),q=new URL(c.req.url).searchParams,projectId=q.get('projectId'),objectiveId=q.get('objectiveId');
    if(!isTeamCoordinatorId(id)||!isTeamCoordinatorId(projectId)||!isTeamCoordinatorId(objectiveId)||q.size!==2)return c.json({error:'INVALID_GRANT_QUERY'},400);
    const scope={workspaceId:config.dashboardOwner.workspaceId,projectId,objectiveId};
    try{
      const result=sqliteTransaction(config.database,'deferred',()=>{
        if(!allowed(config,scope))return undefined;
        const grant=config.policy.readGrant(scope,id);
        return grant?config.inspectGrant?.(grant,config.database):undefined;
      });
      return result?c.json(result):c.json({error:'GRANT_SCOPE_NOT_FOUND'},404);
    }catch{return c.json({error:'GRANT_INSPECTION_UNAVAILABLE'},503);}
  });

  app.get(base+'/:id/history',c=>{
    const config=resolve(c),denied=guard(c,config);if(denied||!config)return denied??c.json({error:'GRANT_MANAGEMENT_UNAVAILABLE'},503);
    const id=c.req.param('id'),q=new URL(c.req.url).searchParams,projectId=q.get('projectId'),objectiveId=q.get('objectiveId'),after=q.get('after');
    if(!isTeamCoordinatorId(id)||!isTeamCoordinatorId(projectId)||!isTeamCoordinatorId(objectiveId)||q.size!==(after===null?2:3)||(after!==null&&(!/^\d{1,15}$/.test(after)||!isRevision(Number(after)))))return c.json({error:'INVALID_GRANT_QUERY'},400);
    const scope={workspaceId:config.dashboardOwner.workspaceId,projectId,objectiveId};
    try{
      const page=sqliteTransaction(config.database,'deferred',()=>allowed(config,scope)&&config.policy.readGrant(scope,id)?config.policy.readGrantHistory(scope,id,Number(after??0)):undefined);
      return page?c.json(page):c.json({error:'GRANT_SCOPE_NOT_FOUND'},404);
    }catch{return c.json({error:'GRANT_MANAGEMENT_UNAVAILABLE'},503);}
  });
}
