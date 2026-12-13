/**
 * Project conversation service for trusted Host composition.
 * Neither plugin receives filesystem handles or supplies an absolute path.
 * No file-derived context, model access, HTTP exposure or implicit grant here.
 */
import {provisionOwnedSession,type ProvisionDeps} from './ai-session-provision.ts';
import {runOwnedSession,runOwnedSessionWithTurns,runOwnedSessionWithTitle,type TitleSessionOperation,type ExtendedSessionOperation,runOwnedSessionImages,type ImageSessionOperation} from './ai-owned-session.ts';
import type {SessionAppendRequest,SessionRecovery} from '../../../packages/storage/ai-session-transaction.ts';
import type {SessionStoreAppend,StoredTurns,TerminalWrite,RunMetricsWrite,StoredSessionTitle,SessionTitleRename,StoredTurnImages} from '../../../packages/storage/ai-session-store.ts';
import type {MessageMetadata,TerminalMetadata} from '../../../packages/storage/ai-turn-metadata.ts';

import type {RunMetrics} from '../../../packages/contracts/ai-run-metrics.ts';
import type {TitleRenameRequest} from '../../../packages/storage/ai-session-title.ts';

import type {ImageInput} from '../../../packages/storage/ai-image-attachment.ts';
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
 async function operate(ref:ProjectConversationRef,op:{kind:'read'}|{kind:'append';request:SessionAppendRequest}|ExtendedSessionOperation|TitleSessionOperation|ImageSessionOperation,requestPermit?:()=>boolean){
  const currentPermit=(p:string,s:string,k:'read'|'append')=>{
   try{return permit(p,s,k)&&(requestPermit===undefined||requestPermit()===true);}catch{return false;}
  };
  try{
   const stable=Object.freeze({projectId:ref.projectId,projectDataId:ref.projectDataId,sessionId:ref.sessionId});
   if(!currentPermit(stable.projectId,stable.sessionId,op.kind))return unavailable;
   // Disk receipts are re-read on each operation, never trusted from UI state
   // or an earlier process. Final execution independently rechecks them.
   const resolved=await provisionOwnedSession({...deps,allow:(p,s)=>p===stable.projectId&&s===stable.sessionId&&currentPermit(p,s,op.kind)},
    stable.projectId,{kind:'resolve',sessionId:stable.sessionId,expectedProjectDataId:stable.projectDataId});
   if(resolved.status!=='ready')return resolved;
   const owned={...deps,resolveBinding:(p:string,s:string,k:'read'|'append')=>p===stable.projectId&&s===stable.sessionId&&k===op.kind&&currentPermit(p,s,k)?resolved.binding:null};
   if('images' in op||'imageRevision' in op)return await runOwnedSessionImages(owned,stable.projectId,stable.sessionId,op);
   if('title' in op||'rename' in op)return await runOwnedSessionWithTitle(owned,stable.projectId,stable.sessionId,op);
   if('turns' in op||'metadata' in op||'terminal' in op||'metrics' in op)return await runOwnedSessionWithTurns(owned,stable.projectId,stable.sessionId,op);
   return await runOwnedSession(owned,stable.projectId,stable.sessionId,op);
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
  async read(ref:ProjectConversationRef,requestPermit?:()=>boolean):Promise<SessionRecovery|SessionStoreAppend>{
   const result=await operate(ref,{kind:'read'},requestPermit);
   return result.status==='ready'&&'messages' in result?result:result.status==='conflict'||result.status==='invalid'||result.status==='unavailable'?{status:result.status}:unavailable;
  },
  async append(ref:ProjectConversationRef,request:SessionAppendRequest):Promise<SessionStoreAppend>{
   const result=await operate(ref,{kind:'append',request});
   return result.status==='ready'||((result.status==='committed'||result.status==='duplicate')&&!('digest' in result))?unavailable:result as SessionStoreAppend;
  },
  async readTitle(ref:ProjectConversationRef,requestPermit:()=>boolean):Promise<StoredSessionTitle>{
   const r=await operate(ref,{kind:'read',title:true},requestPermit);
   return r.status==='ready'&&'title' in r?r:r.status==='conflict'||r.status==='invalid'||r.status==='unavailable'||r.status==='unknown'?{status:r.status}:unavailable;
  },
  async renameTitle(ref:ProjectConversationRef,rename:TitleRenameRequest,requestPermit:()=>boolean):Promise<SessionTitleRename>{
   const r=await operate(ref,{kind:'append',rename},requestPermit);
   if((r.status==='committed'||r.status==='duplicate')&&'title' in r&&typeof r.title==='string'&&'head' in r&&typeof r.head==='string'&&'revision' in r&&typeof r.revision==='number')
    return {status:r.status,title:r.title,head:r.head,revision:r.revision};
   return r.status==='conflict'||r.status==='invalid'||r.status==='unavailable'||r.status==='unknown'||r.status==='limit'?{status:r.status}:unavailable;
  },
  async readTurns(ref:ProjectConversationRef,requestPermit:()=>boolean):Promise<StoredTurns>{
   const r=await operate(ref,{kind:'read',turns:true},requestPermit);
   return r.status==='ready'&&'turns' in r?r:r.status==='conflict'||r.status==='invalid'||r.status==='unavailable'||r.status==='unknown'?{status:r.status}:unavailable;
  },
  async appendTurn(ref:ProjectConversationRef,request:SessionAppendRequest,metadata:MessageMetadata,requestPermit:()=>boolean):Promise<SessionStoreAppend>{
   const r=await operate(ref,{kind:'append',request,metadata},requestPermit);
   return r.status==='ready'||((r.status==='committed'||r.status==='duplicate')&&!('digest' in r))?unavailable:r as SessionStoreAppend;
  },
  /** Internal only until the decoder and upload route are accepted. */
  async appendImageTurn(ref:ProjectConversationRef,request:SessionAppendRequest,metadata:MessageMetadata,images:readonly ImageInput[],requestPermit:()=>boolean):Promise<SessionStoreAppend>{
   const r=await operate(ref,{kind:'append',request,metadata,images},requestPermit);
   if((r.status==='committed'||r.status==='duplicate')&&'digest' in r&&typeof r.digest==='string'&&'revision' in r&&typeof r.revision==='number')return {status:r.status,digest:r.digest,revision:r.revision};
   return r.status==='conflict'||r.status==='invalid'||r.status==='unavailable'||r.status==='unknown'?{status:r.status}:unavailable;
  },
  async readTurnImages(ref:ProjectConversationRef,imageRevision:number,requestPermit:()=>boolean):Promise<StoredTurnImages>{
   const r=await operate(ref,{kind:'read',imageRevision},requestPermit);
   return r.status==='ready'&&'images' in r?r:r.status==='missing'||r.status==='conflict'||r.status==='invalid'||r.status==='unavailable'||r.status==='unknown'?{status:r.status}:unavailable;
  },
  async writeRunMetrics(ref:ProjectConversationRef,userDigest:string,turnId:string,runId:string,assistantDigest:string|null,metrics:RunMetrics,requestPermit:()=>boolean):Promise<RunMetricsWrite>{
   const r=await operate(ref,{kind:'append',userDigest,turnId,runId,assistantDigest,metrics},requestPermit);
   return r.status==='committed'||r.status==='duplicate'?{status:r.status}:r.status==='conflict'||r.status==='invalid'||r.status==='unavailable'||r.status==='unknown'?{status:r.status}:unavailable;
  },
  async writeTerminal(ref:ProjectConversationRef,userDigest:string,terminal:TerminalMetadata,requestPermit:()=>boolean):Promise<TerminalWrite>{
   const r=await operate(ref,{kind:'append',userDigest,terminal},requestPermit);
   return r.status==='ready'||r.status==='limit'||r.status==='missing'?unavailable:{status:r.status};
  },
 });
}
