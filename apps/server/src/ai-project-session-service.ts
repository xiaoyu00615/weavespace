/**
 * Project conversation service for trusted Host composition.
 * Neither plugin receives filesystem handles or supplies an absolute path.
 * No file-derived context, model access, HTTP exposure or implicit grant here.
 */
import {provisionOwnedSession,type ProvisionDeps} from './ai-session-provision.ts';
import {runOwnedSession} from './ai-owned-session.ts';
import type {SessionAppendRequest} from '../../../packages/storage/ai-session-transaction.ts';
import type {SessionStoreAppend} from '../../../packages/storage/ai-session-store.ts';

export interface ProjectConversationRef{
 readonly projectId:string;
 readonly projectDataId:string;
 readonly sessionId:string;
}
export interface ProjectSessionServiceDeps extends Omit<ProvisionDeps,'allow'>{
 /** Trusted Host policy, separate from the normal project disk grant. */
 readonly allow:(projectId:string,sessionId:string,operation:'create'|'read'|'append')=>boolean;
}
export function createProjectSessionService(deps:ProjectSessionServiceDeps){
 const permit=(p:string,s:string,op:'create'|'read'|'append')=>{
  try{return deps.allow(p,s,op)===true;}catch{return false;}
 };
 const unavailable={status:'unavailable'} as const;
 async function operate(ref:ProjectConversationRef,op:{kind:'read'}|{kind:'append';request:SessionAppendRequest}){
  try{
   const stable=Object.freeze({projectId:ref.projectId,projectDataId:ref.projectDataId,sessionId:ref.sessionId});
   if(!permit(stable.projectId,stable.sessionId,op.kind))return unavailable;
   // Disk receipts are re-read on each operation, never trusted from UI state
   // or an earlier process. Final execution independently rechecks them.
   const resolved=await provisionOwnedSession({...deps,allow:(p,s)=>p===stable.projectId&&s===stable.sessionId&&permit(p,s,op.kind)},
    stable.projectId,{kind:'resolve',sessionId:stable.sessionId,expectedProjectDataId:stable.projectDataId});
   if(resolved.status!=='ready')return resolved;
   return await runOwnedSession({...deps,resolveBinding:(p,s,k)=>p===stable.projectId&&s===stable.sessionId&&k===op.kind&&permit(p,s,k)?resolved.binding:null},
    stable.projectId,stable.sessionId,op);
  }catch{return unavailable;}
 }
 return Object.freeze({
  async create(projectId:string,sessionId:string,expectedProjectDataId:string|null){
   if(!permit(projectId,sessionId,'create'))return unavailable;
   const result=await provisionOwnedSession({...deps,allow:(p,s,k)=>k==='initialize'&&p===projectId&&s===sessionId&&permit(p,s,'create')},
    projectId,{kind:'initialize',sessionId,expectedProjectDataId});
   if(result.status!=='ready')return result;
   return {status:'ready' as const,ref:Object.freeze({projectId,projectDataId:result.binding.projectDataId,sessionId})};
  },
  async read(ref:ProjectConversationRef){
   const result=await operate(ref,{kind:'read'});
   return result.status==='committed'||result.status==='duplicate'?unavailable:result;
  },
  async append(ref:ProjectConversationRef,request:SessionAppendRequest):Promise<SessionStoreAppend>{
   const result=await operate(ref,{kind:'append',request});
   return result.status==='ready'?unavailable:result;
  },
 });
}
