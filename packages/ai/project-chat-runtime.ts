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
import type {MessageMetadata,TerminalMetadata,TurnModelSnapshot} from '../storage/ai-turn-metadata.ts';
import type {SessionStoreAppend,TerminalWrite,StoredTurnImages} from '../storage/ai-session-store.ts';
import {parseRunMetrics,type RunMetrics} from '../contracts/ai-run-metrics.ts';
import {draftFitsAiInput,type AiInputLimits} from '../contracts/ai-local-model-limits.ts';
import {AI_CONTEXT_MAX_DRAFT_BYTES,selectAiContext,type AiContextBudget} from '../contracts/ai-context-selection.ts';
import type {ModelEvent,ModelMessage,ModelFailure} from './model-service.ts';
import {prepareImages,type ImageInput} from '../storage/ai-image-attachment.ts';
import {resolveImageContext,ImageContextError} from './project-image-context.ts';

export interface ProjectConversationStore {
 read(ref:ProjectConversationRef,permit?:()=>boolean):Promise<SessionRecovery|SessionStoreAppend>;
 append(ref:ProjectConversationRef,request:SessionAppendRequest):Promise<SessionRecovery|SessionStoreAppend>;
 appendTurn?(ref:ProjectConversationRef,request:SessionAppendRequest,metadata:MessageMetadata,permit:()=>boolean):Promise<SessionStoreAppend>;
 appendImageTurn?(ref:ProjectConversationRef,request:SessionAppendRequest,metadata:MessageMetadata,images:readonly ImageInput[],permit:()=>boolean):Promise<SessionStoreAppend>;
 readTurnImages?(ref:ProjectConversationRef,revision:number,permit:()=>boolean):Promise<StoredTurnImages>;
 writeTerminal?(ref:ProjectConversationRef,userDigest:string,terminal:TerminalMetadata,permit:()=>boolean):Promise<TerminalWrite>;
 writeRunMetrics?(ref:ProjectConversationRef,userDigest:string,turnId:string,runId:string,assistantDigest:string|null,metrics:RunMetrics,permit:()=>boolean):Promise<{readonly status:'committed'|'duplicate'|'conflict'|'unavailable'|'unknown'|'invalid'}>;
}
export type ModelRunResult=
 | {readonly status:'completed';readonly runId:string;readonly text:string;readonly metrics?:RunMetrics}
 | {readonly status:'failed'|'cancelled';readonly runId:string;readonly code?:ModelFailure;readonly metrics?:RunMetrics};
export interface ProjectChatModel {
 prepareRun?(actorId:string,profileId:string):{readonly inputLimits:AiInputLimits;run(messages:readonly ModelMessage[],emit:(event:ModelEvent)=>void,signal?:AbortSignal,permit?:()=>boolean):Promise<ModelRunResult>}|null;
 list?(actorId:string):readonly {id:string;label:string;model:string;supportsImages?:boolean}[];
 run(actorId:string,profileId:string,messages:readonly ModelMessage[],emit:(event:ModelEvent)=>void,signal?:AbortSignal,permit?:()=>boolean):Promise<ModelRunResult>;
 cancel(actorId:string,runId:string):boolean;
}
export type ProjectChatEvent=
 | {readonly version:1;readonly type:'message-accepted';readonly revision:number}
 | {readonly version:1;readonly type:'model';readonly event:ModelEvent}
 | {readonly version:1;readonly type:'assistant-committed';readonly revision:number}
 | {readonly version:1;readonly type:'turn-failed';readonly stage:'read'|'user-append'|'model'|'assistant-append';readonly code?:string}
 | {readonly version:1;readonly type:'turn-cancelled'};
/** Trusted Host admission; displayName alone is untrusted presentation text. */
export interface TurnAdmission {readonly turnId:string;readonly displayName:string;readonly permit:()=>boolean;readonly imageProtocol?:1;readonly images?:readonly ImageInput[]}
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
const MAX_USER_BYTES=AI_CONTEXT_MAX_DRAFT_BYTES,MAX_ACTIVE=64;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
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
  typeof ref.projectDataId==='string'&&UUID.test(ref.projectDataId)&&
  typeof ref.sessionId==='string'&&UUID.test(ref.sessionId);
}
function context(history:readonly SessionMessage[],current:string,budget?:AiContextBudget):readonly ModelMessage[]{
 return selectAiContext(history,current,budget).messages;
}
export function normalizeTurnDisplayName(value:unknown):string|null{
 if(typeof value!=='string'||value.length>128||!unicode(value)||/[\u0000-\u001f\u007f-\u009f]/.test(value))return null;
 const normalized=value.trim();return Array.from(normalized).length<=64?normalized||'你':null;
}
export function createProjectChatRuntime(deps:ProjectChatDeps){
 const locks=new Set<string>();
 const active=new Map<string,{controller:AbortController;actorId:string}>();
 const notify=(fn:(event:ProjectChatEvent)=>void,event:ProjectChatEvent,controller:AbortController):boolean=>{
  try{fn(Object.freeze(event));return true;}catch{controller.abort();return false;}
 };
 return Object.freeze({
  cancel(runId:string):boolean{
   const current=active.get(runId);if(!current||current.actorId!==deps.actorId)return false;
   current.controller.abort();deps.models.cancel(deps.actorId,runId);return true;
  },
  async send(ref:ProjectConversationRef,profileId:string,content:string,onEvent:(event:ProjectChatEvent)=>void,signal?:AbortSignal,turn?:TurnAdmission):Promise<ProjectChatResult>{
   const imageMode=turn?.imageProtocol===1;
   if(turn?.images!==undefined&&!imageMode)return {status:'invalid'};
   if(!validRef(ref)||typeof profileId!=='string'||!/^[a-zA-Z0-9._-]{1,128}$/.test(profileId)||
      typeof content!=='string'||(content.length===0&&!(imageMode&&turn?.images?.length))||!unicode(content)||Buffer.byteLength(content,'utf8')>MAX_USER_BYTES||
      typeof onEvent!=='function')return {status:'invalid'};
   let snapshot:TurnModelSnapshot|undefined,displayName:string|undefined,turnId:string|undefined,startedAt:string|undefined;
   let supportsImages=false;
   let incoming:readonly ImageInput[]=[];
   const allowed=()=>{try{return !turn||turn.permit()===true;}catch{return false;}};
   if(turn){
    const name=normalizeTurnDisplayName(turn.displayName);
    if(!UUID.test(turn.turnId)||name===null||typeof turn.permit!=='function'||!deps.sessions.appendTurn||!deps.sessions.writeTerminal||!deps.models.list)return {status:'invalid'};
    if(!allowed())return {status:'unavailable'};
    try{
     const profile=deps.models.list(deps.actorId).find(p=>p.id===profileId);
     if(!profile)return {status:'unavailable'};
     supportsImages=profile.supportsImages===true;
     snapshot=Object.freeze({profileId:profile.id,label:profile.label,wireModel:profile.model});
    }catch{return {status:'unavailable'};}
    if(imageMode&&(!deps.sessions.appendImageTurn||!deps.sessions.readTurnImages))return {status:'unavailable'};
    if(turn.images!==undefined){
     if(!supportsImages)return {status:'failed',stage:'model',code:'capability'};
     const prepared=prepareImages(turn.images);if(!prepared)return {status:'invalid'};
     incoming=Object.freeze(prepared.map(x=>Object.freeze({mimeType:x.reference.mimeType,data:x.data})));
    }
    displayName=name;turnId=turn.turnId;startedAt=new Date().toISOString();
   }
   // Managed models snapshot approved limits before any history or user append.
   let prepared:ReturnType<NonNullable<ProjectChatModel['prepareRun']>>=null;
   if(deps.models.prepareRun){
    if(signal?.aborted)return {status:'cancelled'};
    if(!allowed())return {status:'unavailable'};
    try{prepared=deps.models.prepareRun(deps.actorId,profileId);}catch{return {status:'unavailable'};}
    if(!prepared||!allowed())return {status:'unavailable'};
    if(!draftFitsAiInput(content,prepared.inputLimits))return {status:'failed',stage:'model',code:'limit'};
   }
   const key=JSON.stringify([ref.projectId,ref.projectDataId,ref.sessionId]);
   if(locks.has(key)||locks.size>=MAX_ACTIVE)return {status:'busy'};
   locks.add(key);
   const controller=new AbortController(),forward=()=>controller.abort();
   signal?.addEventListener('abort',forward,{once:true});
   if(signal?.aborted)controller.abort();
   const emit=(event:ProjectChatEvent)=>notify(onEvent,event,controller);
   let confirmedUser:string|undefined;
   const terminal=async(status:TerminalMetadata['status'],stage:TerminalMetadata['stage'],code?:string):Promise<boolean>=>{
    if(!turnId||!confirmedUser||!deps.sessions.writeTerminal||!allowed())return false;
    // A failed or revoked terminal write cannot fabricate durable state, and
    // must not mask the original result. No retry or bypass of request permit.
    const safeCode=code&&/^[a-z][a-z0-9-]{0,63}$/.test(code)?code:undefined;
    try{const r=await deps.sessions.writeTerminal(ref,confirmedUser,{turnId,status,stage,at:new Date().toISOString(),...(safeCode?{code:safeCode}:{})},allowed);return r.status==='committed'||r.status==='duplicate';}catch{return false;}
   };
   const persistMetrics=async(value:unknown,runId:string|undefined,assistantDigest:string|null):Promise<void>=>{
    if(!turnId||!confirmedUser||!runId||!deps.sessions.writeRunMetrics||!allowed())return;
    const metrics=parseRunMetrics(value);if(!metrics)return;
    try{await deps.sessions.writeRunMetrics(ref,confirmedUser,turnId,runId,assistantDigest,metrics,allowed);}catch{/* metrics uncertainty never changes the committed chat result */}
   };
   const fail=async(stage:'read'|'user-append'|'model'|'assistant-append',code:string,metrics?:RunMetrics,metricsRunId?:string):Promise<ProjectChatResult>=>{
    if(stage==='model'||stage==='assistant-append'){
     const recorded=await terminal(stage==='assistant-append'&&(code==='unknown'||code==='unavailable')?'unconfirmed':'failed',stage,code);
     if(recorded&&metrics)await persistMetrics(metrics,metricsRunId,null);
    }
    emit({version:1,type:'turn-failed',stage,code});return {status:'failed',stage,code};
   };
   const cancelled=async(notify=true,metrics?:RunMetrics,metricsRunId?:string):Promise<ProjectChatResult>=>{
    const recorded=await terminal('cancelled','cancel');
    if(recorded&&metrics)await persistMetrics(metrics,metricsRunId,null);
    if(notify)emit({version:1,type:'turn-cancelled'});
    return {status:'cancelled'};
   };
   let runId:string|undefined;
   try{
    if(controller.signal.aborted)return {status:'cancelled'};
    if(!allowed())return {status:'unavailable'};
    let recovered:Awaited<ReturnType<ProjectConversationStore['read']>>;
    try{recovered=await deps.sessions.read(ref,turn?allowed:undefined);}catch{return await fail('read','unavailable');}
    if(recovered.status!=='ready')return await fail('read',recovered.status);
    // Legacy clients must not silently omit images they cannot display.
    if(!imageMode&&recovered.messages.some(m=>m.images?.length))return await fail('read','image-context-unavailable');
    let messages:readonly ModelMessage[];
    try{
     messages=imageMode?await resolveImageContext(recovered.messages,content,incoming,supportsImages,
      revision=>deps.sessions.readTurnImages!(ref,revision,allowed),()=>allowed()&&!controller.signal.aborted,prepared?.inputLimits.context):context(recovered.messages,content,prepared?.inputLimits.context);
    }catch(e){
     if(controller.signal.aborted)return {status:'cancelled'};
     return await fail('read',e instanceof ImageContextError?e.code:'invalid-history');
    }
    if(controller.signal.aborted)return {status:'cancelled'};
    if(!allowed())return {status:'unavailable'};
    let user:SessionRecovery|SessionStoreAppend;
    try{
     const request:SessionAppendRequest={mutationId:randomUUID(),expectedHead:recovered.head,message:Object.freeze({role:'user',content})};
     if(turnId&&snapshot&&startedAt&&displayName!==undefined){
      const metadata:MessageMetadata={turnId,role:'user',displayName,model:snapshot,at:startedAt,chars:Array.from(content).length};
      user=incoming.length?await deps.sessions.appendImageTurn!(ref,request,metadata,incoming,allowed):
       await deps.sessions.appendTurn!(ref,request,metadata,allowed);
     }else user=await deps.sessions.append(ref,request);
    }catch{return await fail('user-append','unavailable');}
    if(user.status!=='committed'&&user.status!=='duplicate')return await fail('user-append',user.status);
    confirmedUser=user.digest;
    if(!emit({version:1,type:'message-accepted',revision:user.revision}))return await cancelled(false);
    if(controller.signal.aborted)return await cancelled(false);
    if(!allowed())return {status:'unavailable'};
    let completedEvent:ModelEvent|undefined,result:ModelRunResult;
    try{
     const onModelEvent=(event:ModelEvent)=>{
      if(event.type==='started'){
       runId=event.runId;active.set(runId,{controller,actorId:deps.actorId});
      }
      if(event.type==='completed'){completedEvent=event;return;}
      emit({version:1,type:'model',event});
     };
     result=await (prepared?prepared.run(messages,onModelEvent,controller.signal,turn?allowed:undefined):deps.models.run(deps.actorId,profileId,messages,onModelEvent,controller.signal,turn?allowed:undefined));
    }catch{
     if(controller.signal.aborted)return await cancelled();
     return await fail('model','unavailable');
    }
    if(result.status==='cancelled'||controller.signal.aborted){
     return await cancelled(true,result.metrics,result.runId);
    }
    if(result.status!=='completed')return await fail('model',result.code??'provider',result.metrics,result.runId);
    if(Buffer.byteLength(result.text,'utf8')>MAX_USER_BYTES||!unicode(result.text)||!result.text)return await fail('model','invalid-output');
    let assistant:SessionRecovery|SessionStoreAppend;
    try{
     const request:SessionAppendRequest={mutationId:randomUUID(),expectedHead:user.digest,message:Object.freeze({role:'assistant',content:result.text})};
     assistant=turnId&&snapshot?
      await deps.sessions.appendTurn!(ref,request,{turnId,role:'assistant',userDigest:user.digest,model:snapshot,at:new Date().toISOString(),chars:Array.from(result.text).length},allowed):
      await deps.sessions.append(ref,request);
    }catch{return await fail('assistant-append','unavailable',result.metrics,result.runId);}
    if(assistant.status!=='committed'&&assistant.status!=='duplicate')return await fail('assistant-append',assistant.status,result.metrics,result.runId);
    emit({version:1,type:'assistant-committed',revision:assistant.revision});
    if(result.metrics)await persistMetrics(result.metrics,result.runId,assistant.digest);
    if(completedEvent)emit({version:1,type:'model',event:completedEvent});
    return {status:'completed',runId:result.runId,userRevision:user.revision,assistantRevision:assistant.revision};
   }catch{
    if(controller.signal.aborted)return await cancelled();
    return {status:'unavailable'};
   }finally{
    signal?.removeEventListener('abort',forward);
    if(runId)active.delete(runId);
    locks.delete(key);
   }
  },
 });
}
