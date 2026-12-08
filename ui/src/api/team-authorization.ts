import {ApiError} from './client';
const BASE='/api/team-coordinator/v1';
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v);
const obj=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const num=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0;
export const grantActions=['ask','record_claim','request_handoff','confirm_receipt','schedule','request_approval','report','propose_change','submit_for_review'] as const;
export type GrantAction=typeof grantActions[number];
export type GrantInput={projectId:string;objectiveId:string;grantId:string;expectedRevision:number;memberIds:string[];actions:GrantAction[];purpose:string;mode:'shadow';maxActions:number;startsAt:number;endsAt:number;policyRevision:number;approvedInstructionIds:string[]};
export type Grant=Omit<GrantInput,'expectedRevision'|'mode'>&{mode:'shadow'|'copilot'|'autopilot'|'paused';revision:number;revokedAt:number|null};
export type Participant={memberId:string;displayName:string;eligible:boolean;reason:string|null};
export type Readiness={provider:'ready'|'binding_required'|'provider_unavailable'|'identity_conflict'|'account_mismatch';policy:'ready'|'policy_unavailable';policyRevision:number|null;consent:'ready'|'unavailable';grants:'ready'|'unavailable';liveEffects:false};
export type Challenge={token:string;expiresAt:number;scope:'project_coordination';participantPhone:string;projectName:string;receivingPhone:string};
export type Inspection={eligible:false;grantValid:boolean;reason:string;liveEffects:false};
type Page<T,C=string>={items:T[];nextCursor:C|null};
async function request(path:string,body?:unknown,signal?:AbortSignal):Promise<unknown>{
 const response=await fetch(BASE+path,{method:body===undefined?'GET':'POST',credentials:'same-origin',cache:'no-store',redirect:'error',signal,
  ...(body===undefined?{}:{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})});
 if(!response.ok)throw new ApiError('Authorization request failed',response.status);
 if(!/^application\/json(?:;|\s*$)/i.test(response.headers.get('content-type')??''))throw Error('Invalid authorization response');
 return response.json();
}
function checked<T>(value:unknown,guard:(v:unknown)=>v is T):T{if(!guard(value))throw Error('Invalid authorization response');return value;}
const participant=(v:unknown):v is Participant=>obj(v)&&uuid(v.memberId)&&typeof v.displayName==='string'&&typeof v.eligible==='boolean'&&(v.reason===null||typeof v.reason==='string')&&v.eligible===(v.reason===null);
const grant=(v:unknown):v is Grant=>obj(v)&&uuid(v.projectId)&&uuid(v.objectiveId)&&uuid(v.grantId)&&num(v.revision)&&v.revision>0&&
 Array.isArray(v.memberIds)&&v.memberIds.length>0&&v.memberIds.length<=100&&v.memberIds.every(uuid)&&Array.isArray(v.actions)&&v.actions.length>0&&v.actions.every(a=>grantActions.includes(a))&&
 typeof v.purpose==='string'&&['shadow','copilot','autopilot','paused'].includes(String(v.mode))&&num(v.maxActions)&&v.maxActions>=1&&v.maxActions<=100&&
 num(v.startsAt)&&num(v.endsAt)&&v.startsAt<v.endsAt&&num(v.policyRevision)&&Array.isArray(v.approvedInstructionIds)&&v.approvedInstructionIds.every(uuid)&&(v.revokedAt===null||num(v.revokedAt));
function page<T,C>(v:unknown,guard:(x:unknown)=>x is T,cursor:(x:unknown)=>x is C):Page<T,C>{
 if(!obj(v)||!Array.isArray(v.items)||v.items.length>20||!v.items.every(guard)||!(v.nextCursor===null||cursor(v.nextCursor)))throw Error('Invalid page');
 return {items:v.items,nextCursor:v.nextCursor};
}
const query=(values:Record<string,string>)=>'?'+new URLSearchParams(values);
export const teamAuthorizationApi={
 async readiness(projectId:string,signal?:AbortSignal){
  return checked(await request('/host/dependencies'+query({projectId}),undefined,signal),(v):v is Readiness=>obj(v)&&
   ['ready','binding_required','provider_unavailable','identity_conflict','account_mismatch'].includes(String(v.provider))&&
   ['ready','policy_unavailable'].includes(String(v.policy))&&(v.policyRevision===null||num(v.policyRevision))&&['ready','unavailable'].includes(String(v.consent))&&['ready','unavailable'].includes(String(v.grants))&&v.liveEffects===false);
 },
 async bind(signal?:AbortSignal){const v=await request('/host/transport/bind',{confirm:true},signal);if(!obj(v)||v.state!=='ready')throw Error('Invalid receipt');},
 async policy(projectId:string,expectedRevision:number,signal?:AbortSignal){const v=await request('/host/policy',{projectId,expectedRevision,mode:'shadow'},signal);if(!obj(v)||v.mode!=='shadow'||v.revision!==expectedRevision+1)throw Error('Invalid receipt');},
 async challenge(projectId:string,enrollmentId:string,signal?:AbortSignal){
  return checked(await request('/host/consent/challenge',{projectId,enrollmentId},signal),(v):v is Challenge=>obj(v)&&typeof v.token==='string'&&/^[a-f0-9]{64}$/.test(v.token)&&num(v.expiresAt)&&v.scope==='project_coordination'&&typeof v.participantPhone==='string'&&typeof v.receivingPhone==='string'&&typeof v.projectName==='string');
 },
 async participants(projectId:string,after?:string,signal?:AbortSignal){return page(await request('/host/participants'+query({projectId,...(after?{after}:{})}),undefined,signal),participant,uuid);},
 async grants(projectId:string,objectiveId:string,after?:string,signal?:AbortSignal){
  const v=await request('/grants'+query({projectId,objectiveId,...(after?{after}:{})}),undefined,signal);
  if(!obj(v)||!(v.currentPolicyRevision===null||num(v.currentPolicyRevision)))throw Error('Invalid policy revision');
  return {...page(v,(x):x is Grant=>grant(x)&&x.projectId===projectId&&x.objectiveId===objectiveId,uuid),currentPolicyRevision:v.currentPolicyRevision};
 },
 async save(input:GrantInput,signal?:AbortSignal){return checked(await request('/grants',input,signal),(v):v is Grant=>grant(v)&&v.grantId===input.grantId&&v.projectId===input.projectId&&v.objectiveId===input.objectiveId&&v.revision===input.expectedRevision+1&&v.revokedAt===null);},
 async revoke(g:Grant,signal?:AbortSignal){return checked(await request('/grants/'+g.grantId+'/revoke',{projectId:g.projectId,objectiveId:g.objectiveId,expectedRevision:g.revision},signal),(v):v is Grant=>grant(v)&&v.grantId===g.grantId&&v.projectId===g.projectId&&v.objectiveId===g.objectiveId&&v.revision===g.revision+1&&v.revokedAt!==null);},
 async history(g:Grant,after?:number,signal?:AbortSignal){return page(await request('/grants/'+g.grantId+'/history'+query({projectId:g.projectId,objectiveId:g.objectiveId,...(after!==undefined?{after:String(after)}:{})}),undefined,signal),(v):v is Grant=>grant(v)&&v.grantId===g.grantId&&v.projectId===g.projectId&&v.objectiveId===g.objectiveId,num);},
 async inspect(g:Grant,signal?:AbortSignal){return checked(await request('/grants/'+g.grantId+'/eligibility'+query({projectId:g.projectId,objectiveId:g.objectiveId}),undefined,signal),(v):v is Inspection=>obj(v)&&v.eligible===false&&v.liveEffects===false&&typeof v.grantValid==='boolean'&&typeof v.reason==='string');}
};
