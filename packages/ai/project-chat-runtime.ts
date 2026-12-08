/**
 * Internal text-chat orchestration over the project session and model services.
 * Host binds actor and conversation ownership; plugins never supply credentials,
 * filesystem handles, project paths or actor identities.
 */
import {randomUUID} from 'node:crypto';
export interface ProjectConversationRef {
 readonly projectId:string;
 readonly projectDataId:string;
 readonly sessionId:string;
}
import type {SessionAppendRequest,SessionMessage,SessionRecovery} from '../storage/ai-session-transaction.ts';
import type {SessionStoreAppend} from '../storage/ai-session-store.ts';
import type {ModelEvent,ModelMessage,ModelFailure} from './model-service.ts';

export interface ProjectConversationStore {
 read(ref:ProjectConversationRef):Promise<SessionRecovery|{readonly status:'unavailable'|'invalid'|'conflict'}>;
 append(ref:ProjectConversationRef,request:SessionAppendRequest):Promise<SessionStoreAppend>;
}
export type ModelRunResult=
 | {readonly status:'completed';readonly runId:string;readonly text:string}
 | {readonly status:'failed'|'cancelled';readonly runId:string;readonly code?:ModelFailure};
export interface ProjectChatModel {
 run(actorId:string,profileId:string,messages:readonly ModelMessage[],emit:(event:ModelEvent)=>void,signal?:AbortSignal):Promise<ModelRunResult>;
 cancel(actorId:string,runId:string):boolean;
}
export type ProjectChatEvent=
 | {readonly version:1;readonly type:'message-accepted';readonly revision:number}
 | {readonly version:1;readonly type:'model';readonly event:ModelEvent}
 | {readonly version:1;readonly type:'assistant-committed';readonly revision:number}
 | {readonly version:1;readonly type:'turn-failed';readonly stage:'read'|'user-append'|'model'|'assistant-append';readonly code?:string}
 | {readonly version:1;readonly type:'turn-cancelled'};
export interface ProjectChatDeps {
 readonly actorId:string;
 readonly sessions:ProjectConversationStore;
 readonly models:ProjectChatModel;
}
export type ProjectChatResult=
 | {readonly status:'completed';readonly runId:string;readonly userRevision:number;readonly assistantRevision:number}
 | {readonly status:'failed';readonly stage:'read'|'user-append'|'model'|'assistant-append';readonly code?:string}
 | {readonly status:'cancelled'}
 | {readonly status:'busy'|'invalid'|'unavailable'};
const MAX_USER_BYTES=64*1024,MAX_CONTEXT_BYTES=256*1024,MAX_CONTEXT_MESSAGES=128,MAX_ACTIVE=64;
function unicode(text:string):boolean{
 for(let i=0;i<text.length;i++){
  const c=text.charCodeAt(i);
  if(c>=0xd800&&c<=0xdbff){const n=text.charCodeAt(++i);if(!(n>=0xdc00&&n<=0xdfff))return false;}
  else if(c>=0xdc00&&c<=0xdfff)return false;
 }
 return true;
}
function validRef(ref:ProjectConversationRef):boolean{
 return !!ref&&typeof ref.projectId==='string'&&ref.projectId.length>0&&ref.projectId.length<=128&&
  typeof ref.projectDataId==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(ref.projectDataId)&&
  typeof ref.sessionId==='string'&&/^[0-9a-f-]{36}$/.test(ref.sessionId);
}
function context(history:readonly SessionMessage[],current:string):readonly ModelMessage[]{
 const result:ModelMessage[]=[{role:'user',content:current}];
 let bytes=Buffer.byteLength(current,'utf8');
 for(let i=history.length-1;i>=0&&result.length<MAX_CONTEXT_MESSAGES;i--){
  const m=history[i];
  if(!m||!['user','assistant'].includes(m.role)||typeof m.content!=='string'||!unicode(m.content))throw Error('invalid history');
  const size=Buffer.byteLength(m.content,'utf8');
  if(size>MAX_CONTEXT_BYTES)throw Error('invalid history');
  if(bytes+size>MAX_CONTEXT_BYTES)break;
  result.unshift({role:m.role,content:m.content});bytes+=size;
 }
 return Object.freeze(result.map(m=>Object.freeze(m)));
}
export function createProjectChatRuntime(deps:ProjectChatDeps){
 const locks=new Set<string>();
 const active=new Map<string,{controller:AbortController;actorId:string}>();
 const emit=(fn:(event:ProjectChatEvent)=>void,event:ProjectChatEvent,controller:AbortController):boolean=>{
  try{fn(Object.freeze(event));return true;}catch{controller.abort();return false;}
 };
 return Object.freeze({
  cancel(runId:string):boolean{
   const current=active.get(runId);if(!current||current.actorId!==deps.actorId)return false;
   current.controller.abort();return deps.models.cancel(deps.actorId,runId)||current.controller.signal.aborted;
  },
  async send(ref:ProjectConversationRef,profileId:string,content:string,onEvent:(event:ProjectChatEvent)=>void,signal?:AbortSignal):Promise<ProjectChatResult>{
   if(!validRef(ref)||typeof profileId!=='string'||!/^[a-zA-Z0-9._-]{1,128}$/.test(profileId)||
      typeof content!=='string'||content.length===0||!unicode(content)||Buffer.byteLength(content,'utf8')>MAX_USER_BYTES||
      typeof onEvent!=='function')return {status:'invalid'};
   const key=JSON.stringify([ref.projectId,ref.projectDataId,ref.sessionId]);
   if(locks.has(key)||locks.size>=MAX_ACTIVE)return {status:'busy'};
   locks.add(key);
   const controller=new AbortController(),forward=()=>controller.abort();
   signal?.addEventListener('abort',forward,{once:true});
   if(signal?.aborted)controller.abort();
   const notify=(event:ProjectChatEvent)=>emit(onEvent,event,controller);
   let runId:string|undefined;
   try{
    if(controller.signal.aborted)return {status:'cancelled'};
    const recovered=await deps.sessions.read(ref);
    if(recovered.status!=='ready'){
     notify({version:1,type:'turn-failed',stage:'read',code:recovered.status});
     return {status:'failed',stage:'read',code:recovered.status};
    }
    let messages:readonly ModelMessage[];
    try{messages=context(recovered.messages,content);}catch{
     notify({version:1,type:'turn-failed',stage:'read',code:'invalid-history'});
     return {status:'failed',stage:'read',code:'invalid-history'};
    }
    if(controller.signal.aborted)return {status:'cancelled'};
    const user=await deps.sessions.append(ref,{mutationId:randomUUID(),expectedHead:recovered.head,
      message:Object.freeze({role:'user',content})});
    if(user.status!=='committed'&&user.status!=='duplicate'){
     notify({version:1,type:'turn-failed',stage:'user-append',code:user.status});
     return {status:'failed',stage:'user-append',code:user.status};
    }
    if(!notify({version:1,type:'message-accepted',revision:user.revision}))return {status:'cancelled'};
    if(controller.signal.aborted)return {status:'cancelled'};
    let completedEvent:ModelEvent|undefined;
    const result=await deps.models.run(deps.actorId,profileId,messages,event=>{
     if(event.type==='started'){
      runId=event.runId;active.set(runId,{controller,actorId:deps.actorId});
     }
     if(event.type==='completed'){completedEvent=event;return;}
     notify({version:1,type:'model',event});
    },controller.signal);
    if(result.status==='cancelled'||controller.signal.aborted){
     notify({version:1,type:'turn-cancelled'});
     return {status:'cancelled'};
    }
    if(result.status!=='completed'){
     notify({version:1,type:'turn-failed',stage:'model',code:result.code});
     return {status:'failed',stage:'model',code:result.code};
    }
    if(Buffer.byteLength(result.text,'utf8')>MAX_USER_BYTES||!unicode(result.text)||!result.text){
     notify({version:1,type:'turn-failed',stage:'model',code:'invalid-output'});
     return {status:'failed',stage:'model',code:'invalid-output'};
    }
    const assistant=await deps.sessions.append(ref,{mutationId:randomUUID(),expectedHead:user.digest,
      message:Object.freeze({role:'assistant',content:result.text})});
    if(assistant.status!=='committed'&&assistant.status!=='duplicate'){
     notify({version:1,type:'turn-failed',stage:'assistant-append',code:assistant.status});
     return {status:'failed',stage:'assistant-append',code:assistant.status};
    }
    notify({version:1,type:'assistant-committed',revision:assistant.revision});
    if(completedEvent)notify({version:1,type:'model',event:completedEvent});
    return {status:'completed',runId:result.runId,userRevision:user.revision,assistantRevision:assistant.revision};
   }catch{
    if(controller.signal.aborted)notify({version:1,type:'turn-cancelled'});
    else notify({version:1,type:'turn-failed',stage:'model',code:'unavailable'});
    return controller.signal.aborted?{status:'cancelled'}:{status:'unavailable'};
   }finally{
    signal?.removeEventListener('abort',forward);
    if(runId)active.delete(runId);
    locks.delete(key);
   }
  },
 });
}
