import type { Context, Hono } from 'hono';
import { readRequestBodyTextWithCap } from '../agent/media-bounds';
import { isTeamCoordinatorId } from '../agent/team-coordinator/contracts';
import { isProjectName, type ProductionTeamCoordinatorHost } from '../agent/team-coordinator/production-host';
import type { ProductionParticipantAuthorization } from '../agent/team-coordinator/production-participant-authorization';
import { isRevision } from '../agent/team-coordinator/policy-store';
import { sqliteTransaction, isRecord } from '../domain/sqlite-values';
import type { DashboardAuth } from './dashboard-auth';

export type ProductionHostState =
  | { state: 'authentication_required' | 'unavailable' }
  | { state: 'configured'; host: ProductionTeamCoordinatorHost; authorization?: ProductionParticipantAuthorization };

const PATH = '/api/team-coordinator/v1/host';

async function readBody(c: Context): Promise<Record<string, unknown> | undefined> {
  if (!/^application\/json(?:\s*;|\s*$)/i.test(c.req.header('content-type') ?? '')) return undefined;
  try {
    const value: unknown = JSON.parse(await readRequestBodyTextWithCap(c.req.raw, 2048));
    return isRecord(value) ? value : undefined;
  } catch { return undefined; }
}

export function registerTeamCoordinatorHostRoutes(
  app: Hono, auth: DashboardAuth, config: ProductionHostState, effectiveOrigin: (c: Context) => string,
): void {
  const canMutate = (c: Context) => {
    const origin = c.req.header('origin');
    const site = c.req.header('sec-fetch-site');
    return (!origin || origin === effectiveOrigin(c)) && (!site || site === 'same-origin' || site === 'none');
  };

  app.get(PATH + '/status', c => {
    c.header('Cache-Control', 'no-store');
    if (config.state === 'authentication_required') return c.json({ state: config.state });
    if (auth.browserSessionEpoch(c) === undefined) return c.json({ error: 'OWNER_AUTH_REQUIRED' }, 401);
    if (config.state !== 'configured') return c.json({ error: 'TEAM_HOST_UNAVAILABLE', state: 'configuration_unavailable' }, 503);
    try { return c.json({ state: config.host.status() }); }
    catch { return c.json({ error: 'TEAM_HOST_STORAGE_INTEGRITY_FAILURE', state: 'storage_integrity_failure' }, 503); }
  });

  const authorizationGuard = (c:Context, mutation=false) => {
    c.header('Cache-Control','no-store');
    if(auth.browserSessionEpoch(c)===undefined)return c.json({error:'OWNER_AUTH_REQUIRED'},401);
    if(mutation&&!canMutate(c))return c.json({error:'CROSS_ORIGIN_FORBIDDEN'},403);
    if(config.state!=='configured'||!config.authorization)return c.json({error:'TEAM_AUTHORIZATION_UNAVAILABLE'},503);
    return undefined;
  };

  app.get(PATH+'/dependencies',c=>{
    const denied=authorizationGuard(c);
    if(denied||config.state!=='configured'||!config.authorization)return denied??c.json({error:'TEAM_AUTHORIZATION_UNAVAILABLE'},503);
    const q=new URL(c.req.url).searchParams,projectId=q.get('projectId');
    if(!isTeamCoordinatorId(projectId)||q.size!==1)return c.json({error:'INVALID_PROJECT_SCOPE'},400);
    try{
      const owner=config.host.dashboardOwner;
      if(!owner||!sqliteTransaction(config.host.database,'deferred',()=>config.host.canReadProject({...owner,projectId},config.host.database)))return c.json({error:'PROJECT_NOT_FOUND'},404);
      return c.json(config.authorization.readiness(projectId));
    }catch{return c.json({error:'TEAM_AUTHORIZATION_UNAVAILABLE'},503);}
  });
  app.get(PATH+'/participants',c=>{
    const denied=authorizationGuard(c);
    if(denied||config.state!=='configured'||!config.authorization)return denied??c.json({error:'TEAM_AUTHORIZATION_UNAVAILABLE'},503);
    const q=new URL(c.req.url).searchParams,projectId=q.get('projectId'),after=q.get('after');
    if(!isTeamCoordinatorId(projectId)||(after!==null&&!isTeamCoordinatorId(after))||q.size!==(after===null?1:2))return c.json({error:'INVALID_PROJECT_SCOPE'},400);
    try{
      const page=config.authorization.participants(projectId,after??'');
      return page?c.json(page):c.json({error:'PROJECT_NOT_FOUND'},404);
    }catch{return c.json({error:'TEAM_AUTHORIZATION_UNAVAILABLE'},503);}
  });
  app.post(PATH+'/transport/bind',async c=>{
    const denied=authorizationGuard(c,true);
    if(denied||config.state!=='configured'||!config.authorization)return denied??c.json({error:'TEAM_AUTHORIZATION_UNAVAILABLE'},503);
    const value=await readBody(c);
    if(auth.browserSessionEpoch(c)===undefined)return c.json({error:'OWNER_AUTH_REQUIRED'},401);
    if(!value||Object.keys(value).length!==1||value.confirm!==true)return c.json({error:'INVALID_BIND_CONFIRMATION'},400);
    try{
      const state=config.authorization.bind();
      return c.json({state},state==='ready'?200:state==='account_mismatch'?409:503);
    }catch{return c.json({error:'TEAM_AUTHORIZATION_UNAVAILABLE'},503);}
  });
  app.post(PATH+'/policy',async c=>{
    const denied=authorizationGuard(c,true);
    if(denied||config.state!=='configured'||!config.authorization)return denied??c.json({error:'TEAM_AUTHORIZATION_UNAVAILABLE'},503);
    const value=await readBody(c);
    if(auth.browserSessionEpoch(c)===undefined)return c.json({error:'OWNER_AUTH_REQUIRED'},401);
    if(!value||Object.keys(value).length!==3||!isTeamCoordinatorId(value.projectId)||value.mode!=='shadow'||!isRevision(value.expectedRevision))return c.json({error:'INVALID_POLICY'},400);
    try{
      const revision=config.authorization.setPolicy(value.projectId,value.expectedRevision);
      return revision===undefined?c.json({error:'PROJECT_NOT_FOUND'},404):c.json({revision,mode:'shadow'});
    }catch(error){return error instanceof Error&&error.message==='policy_revision_conflict'?c.json({error:'POLICY_REVISION_CONFLICT'},409):c.json({error:'TEAM_AUTHORIZATION_UNAVAILABLE'},503);}
  });
  app.post(PATH+'/consent/challenge',async c=>{
    const denied=authorizationGuard(c,true);
    if(denied||config.state!=='configured'||!config.authorization)return denied??c.json({error:'TEAM_AUTHORIZATION_UNAVAILABLE'},503);
    const value=await readBody(c);
    if(auth.browserSessionEpoch(c)===undefined)return c.json({error:'OWNER_AUTH_REQUIRED'},401);
    if(!value||Object.keys(value).length!==2||!isTeamCoordinatorId(value.projectId)||!isTeamCoordinatorId(value.enrollmentId))return c.json({error:'INVALID_CONSENT_CHALLENGE'},400);
    try{
      const challenge=config.authorization.challenge(value.projectId,value.enrollmentId);
      return challenge?c.json(challenge,201):c.json({error:'ENROLLMENT_NOT_FOUND'},404);
    }catch(error){
      if(error instanceof Error&&(error.message==='identity_unverified'||error.message==='enrollment_not_pending'))return c.json({error:error.message},409);
      return c.json({error:'TEAM_AUTHORIZATION_UNAVAILABLE'},503);
    }
  });

  app.post(PATH + '/setup', async c => {
    c.header('Cache-Control', 'no-store');
    if (auth.browserSessionEpoch(c) === undefined) return c.json({ error: 'OWNER_AUTH_REQUIRED' }, 401);
    if (!canMutate(c)) return c.json({ error: 'CROSS_ORIGIN_FORBIDDEN' }, 403);
    if (config.state !== 'configured') return c.json({ error: 'TEAM_HOST_UNAVAILABLE' }, 503);
    const body = await readBody(c);
    if (!body || Object.keys(body).length !== 1 || body.confirm !== true) return c.json({ error: 'INVALID_SETUP_CONFIRMATION' }, 400);
    if (auth.browserSessionEpoch(c) === undefined) return c.json({ error: 'OWNER_AUTH_REQUIRED' }, 401);
    try {
      const created = config.host.provision();
      return c.json({ state: config.host.status() }, created ? 201 : 200);
    } catch { return c.json({ error: 'TEAM_HOST_UNAVAILABLE' }, 503); }
  });

  app.post(PATH + '/projects', async c => {
    c.header('Cache-Control', 'no-store');
    if (auth.browserSessionEpoch(c) === undefined) return c.json({ error: 'OWNER_AUTH_REQUIRED' }, 401);
    if (!canMutate(c)) return c.json({ error: 'CROSS_ORIGIN_FORBIDDEN' }, 403);
    if (config.state !== 'configured') return c.json({ error: 'TEAM_HOST_UNAVAILABLE' }, 503);
    const body = await readBody(c);
    if (!body || Object.keys(body).length !== 2 || !isProjectName(body.name) || !isTeamCoordinatorId(body.requestId)) {
      return c.json({ error: 'INVALID_PROJECT_CREATION' }, 400);
    }
    if (auth.browserSessionEpoch(c) === undefined) return c.json({ error: 'OWNER_AUTH_REQUIRED' }, 401);
    try {
      if (config.host.status() !== 'ready') return c.json({ error: 'TEAM_HOST_NOT_READY' }, 503);
      const result = config.host.createProject(body.name, body.requestId);
      return result ? c.json(result.project, result.created ? 201 : 200) : c.json({ error: 'PROJECT_CREATION_CONFLICT' }, 409);
    } catch { return c.json({ error: 'TEAM_HOST_UNAVAILABLE' }, 503); }
  });
}
