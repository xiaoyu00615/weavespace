import {AI_PROJECT_AUTHORIZATION_READ_ACTION,parseAiProjectAuthorizationRead} from '../../../../packages/contracts/ai-project-authorization-read.ts';
import {AI_PROJECT_AUTHORIZATION_EDIT_ACTION,AI_PROJECT_AUTHORIZATION_MANAGE_ACTION,parseAiProjectGrantEdit,parseAiProjectGrantManage,parseAiProjectGrantOutcome} from '../../../../packages/contracts/ai-project-authorization.ts';
import type {AiAdapterPluginInfo,AiAdapterPluginsPort,AiAdapterPluginChange} from '../../../../packages/contracts/ai-adapter-plugins.ts';
import type {PluginManifest,PluginStatus} from '../../../../packages/contracts/types.ts';
import {validateManifest} from '../../../../packages/plugin-runtime/index.ts';
import {parseAiApprovedParameterViews} from '../../../../packages/contracts/ai-approved-parameter-view.ts';
import {parseAiProviderCatalogV2} from '../../../../packages/contracts/ai-provider-catalog.ts';
import {parseAiProviderProbeDiagnostic} from '../../../../packages/contracts/ai-provider-settings.ts';
import type {AiProviderSettingsState,AiProviderSettingsPort,AiProviderSettingsSaveResult,AiProviderProbeResult,AiProviderProbeFailure,AiProviderOperationOptions,AiProviderOperationPhase,AiApprovalModeResult} from '../../../../packages/contracts/ai-provider-settings.ts';
import {parseAiCatalog} from '../../../../packages/contracts/ai-model-catalog.ts';
import {isAiImageMime,AI_IMAGE_INPUT_MAX_COUNT,AI_IMAGE_INPUT_MAX_BYTES,AI_IMAGE_INPUT_TOTAL_BYTES,type AiImageWire} from '../../../../packages/contracts/ai-image-input.ts';
import {parseAiInputLimits} from '../../../../packages/contracts/ai-local-model-limits.ts';
import type {AiClientPort,AiConversation,AiMessage,AiProfile,AiTurnResult,AiTurnEvent} from '../../../../packages/contracts/ai-client.ts';
import {parseTitlePage,parseTitleEdit} from '../../../../packages/contracts/ai-session-title-view.ts';
import {parseAiModelVisuals} from '../../../../packages/contracts/ai-adapter-visual.ts';
import {parseAiTurnHistory,legacyAiTurnHistory} from '../../../../packages/contracts/ai-turn-view.ts';
import {createLiveClient,probeAiHostAvailability} from './client-api.ts';
const base='/api/extensions/ai/';
const JSON_TIMEOUT=20_000;
const APPROVAL_TIMEOUT=130_000;
const CONNECTION_TIMEOUT=310_000;
const object=(v:unknown):Record<string,unknown>=>{
 if(!v||typeof v!=='object'||Array.isArray(v))throw Error('响应格式异常');
 return v as Record<string,unknown>;
};
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v);
async function token(signal=AbortSignal.timeout(JSON_TIMEOUT)):Promise<string>{
 const r=await fetch('/api/session-token',{cache:'no-store',redirect:'error',signal}),b=object(await r.json());
 if(!r.ok||typeof b.token!=='string'||!b.token)throw Error('Host 未就绪');
 return b.token;
}
async function request(action:string,body:object,t:string,signal?:AbortSignal){
 return fetch(base+action,{method:'POST',headers:{'content-type':'application/json','x-ws-token':t},body:JSON.stringify(body),signal,cache:'no-store',redirect:'error'});
}
function refOf(v:unknown,projectId:string):AiConversation{
 const b=object(v);
 if(b.projectId!==projectId||!uuid(b.projectDataId)||!uuid(b.sessionId))throw Error('会话身份异常');
 return {projectId,projectDataId:b.projectDataId,sessionId:b.sessionId};
}
const terminal=new Set(['completed','cancelled','failed','unavailable','busy','invalid']);
export function createAiClient(allowed:()=>boolean=()=>false,readDisplayName:()=>string=()=> '你'):AiClientPort{
 const live=createLiveClient();
 const ensure=()=>{if(!allowed())throw Error('AI 仅在真实托管模式可用');};
 const ensureHost=async()=>{
  ensure();
  if(!await probeAiHostAvailability())throw Error('AI Host 扩展未启用');
  ensure();
 };
 const guardedJson=async(action:string,body:object)=>{
  await ensureHost();const t=await token();ensure();
  const timeout=action==='model-catalog-stage'?APPROVAL_TIMEOUT:action==='connection-test'?CONNECTION_TIMEOUT:JSON_TIMEOUT;
  const response=await request(action,body,t,AbortSignal.timeout(timeout));ensure();
  const b=object(await response.json());ensure();
  if(!response.ok||b.status!=='ready')throw Error(response.status===403?'AI 未授权或项目不可用':response.status===501?'AI Host 未启用':'操作未确认，请刷新历史后核对');
  return b;
 };
 const providerRequest=async(action:string,body:object,timeout:number,options?:AiProviderOperationOptions)=>{
  const deadline=AbortSignal.timeout(timeout);
  const signal=options?.signal?AbortSignal.any([deadline,options.signal]):deadline;
  signal.throwIfAborted();await ensureHost();signal.throwIfAborted();
  const t=await token();ensure();signal.throwIfAborted();
  const response=await request('provider-settings-'+action,{...body,...(options?.onPhase?{progress:true}:{}),...(options?.expectedApprovalMode?{expectedApprovalMode:options.expectedApprovalMode}:{})},t,signal);ensure();
  if(!response.headers.get('content-type')?.startsWith('application/x-ndjson')){
   const b=object(await response.json());ensure();signal.throwIfAborted();return {response,b};
  }
  if(!response.ok||!response.body||!options?.onPhase)throw Error('配置响应格式异常');
  const reader=response.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true});
  let buffer='',bytes=0,result:Record<string,unknown>|null=null,phase:AiProviderOperationPhase|undefined;
  try{
   while(true){
    signal.throwIfAborted();ensure();const chunk=await reader.read();
    if(chunk.done){buffer+=decoder.decode();break;}
    bytes+=chunk.value.byteLength;if(bytes>512*1024)throw Error('配置响应过大');
    buffer+=decoder.decode(chunk.value,{stream:true});
    let i:number;
    while((i=buffer.indexOf('\n'))>=0){
     const line=buffer.slice(0,i);buffer=buffer.slice(i+1);
     if(!line||result)throw Error('配置响应顺序异常');
     const frame=object(JSON.parse(line));
     if(frame.type==='provider-phase'){
      const next=frame.phase;
      const running=action==='save'?'persisting':'connecting';
      if(next!=='approval'&&next!=='connecting'&&next!=='persisting')throw Error('配置阶段异常');
      if((next!=='approval'&&next!==running)||(phase&&(phase!=='approval'||next!==running)))throw Error('配置阶段异常');
      phase=next;options.onPhase(next);
     }else if(frame.type==='result'){result=object(frame.result);}
     else throw Error('配置事件异常');
    }
   }
   ensure();signal.throwIfAborted();if(buffer||!result)throw Error('配置响应不完整');
   return {response,b:result};
  }finally{try{await reader.cancel();}catch{}reader.releaseLock();}
 };
 const state=(value:unknown):AiProviderSettingsState=>{
  const s=object(value),catalog=parseAiProviderCatalogV2(s.catalog);
  if(!(s.revision===null||typeof s.revision==='string'&&s.revision.length>0&&s.revision.length<=256)||typeof s.canSave!=='boolean'||
   !Array.isArray(s.configuredProviderIds)||!s.configuredProviderIds.every(id=>typeof id==='string'&&catalog.providers.some(p=>p.id===id))||
   new Set(s.configuredProviderIds).size!==s.configuredProviderIds.length)throw Error('配置状态异常');
  if(s.approvalMode!==undefined&&s.approvalMode!=='strict'&&s.approvalMode!=='personal')throw Error('批准模式异常');
  if(s.approvalModeEditable!==undefined&&typeof s.approvalModeEditable!=='boolean'||s.approvalModeRemembered!==undefined&&typeof s.approvalModeRemembered!=='boolean')throw Error('批准模式状态异常');
  return {catalog,...(Object.hasOwn(s,'approvedParameters')?{approvedParameters:parseAiApprovedParameterViews(s.approvedParameters,catalog)}:{}),revision:s.revision,canSave:s.canSave,configuredProviderIds:s.configuredProviderIds as string[],...(s.approvalMode?{approvalMode:s.approvalMode}:{}),...(s.approvalModeEditable===true?{approvalModeEditable:true,approvalModeRemembered:s.approvalModeRemembered===true}:{})};
 };
 const pluginInfo=(value:unknown):AiAdapterPluginInfo=>{
  const v=object(value),m=object(v.manifest);
  const statuses:readonly string[]=['DISCOVERED','VALIDATED','REGISTERED','ACTIVATING','ACTIVE','DEACTIVATING','INACTIVE','BLOCKED_DEPENDENCY','DENIED_PERMISSION','FAILED','QUARANTINED'];
  if(validateManifest(m).length||!Array.isArray(m.provides)||!m.provides.includes('ai.model-adapter')||
   !['provides','requires','requestedPermissions','fileExtensions','activationEvents'].every(k=>Array.isArray(m[k])&&(m[k] as unknown[]).length<=32&&(m[k] as unknown[]).every(x=>typeof x==='string'&&x.length<=128))||
   typeof v.status!=='string'||!statuses.includes(v.status))throw Error('适配器插件状态格式异常');
  const manifest=m as unknown as PluginManifest;
  return {manifest,status:v.status as PluginStatus,...(typeof v.errorCode==='string'&&/^ERR_[A-Z0-9_]{1,80}$/.test(v.errorCode)?{errorCode:v.errorCode}:{})};
 };
 let visualRevision=0;
 const visualListeners=new Set<()=>void>();
 const visualChanged=()=>{visualRevision++;for(const fn of [...visualListeners])fn();};
 const adapterPlugins:AiAdapterPluginsPort={
  async list(){
   const {response,b}=await providerRequest('adapters-list',{},JSON_TIMEOUT);
   if(response.status===404||response.status===501)return [];
   if(!response.ok||b.status!=='ready'||!Array.isArray(b.plugins)||b.plugins.length>32)throw Error('ERR_ADAPTER_PLUGIN_LIST_UNAVAILABLE');
   const plugins=b.plugins.map(pluginInfo);
   if(new Set(plugins.map(p=>p.manifest.id)).size!==plugins.length)throw Error('ERR_ADAPTER_PLUGIN_LIST_CONFLICT');
   return plugins;
  },
  async setEnabled(id,enabled,expectedEnabled){
   visualChanged();
   try{
   const {response,b}=await providerRequest('adapters-set',{id,enabled,expectedEnabled},JSON_TIMEOUT);
   const plugin=b.plugin===undefined?undefined:pluginInfo(b.plugin);
   if(plugin&&plugin.manifest.id!==id)throw Error('ERR_ADAPTER_PLUGIN_STATE_CONFLICT');
   if(response.ok&&b.status==='ready'&&plugin&&(plugin.status==='ACTIVE')===enabled)return {status:'ready',plugin};
   const statuses=['conflict','busy','invalid','denied','unavailable'];
   return {status:typeof b.status==='string'&&statuses.includes(b.status)?b.status:'unavailable',...(plugin?{plugin}:{})} as AiAdapterPluginChange;
   }finally{visualChanged();}
  }
 };
 const providerSettings:AiProviderSettingsPort={
  async changeApprovalMode(mode,remember,expectedMode,signal){
   const {response,b}=await providerRequest('mode',{mode,remember,expectedMode},70_000,{signal});
   if(response.ok&&b.status==='ready'&&b.mode===mode&&typeof b.remembered==='boolean'&&b.remembered===(mode==='personal'&&remember))return {status:'ready',mode,remembered:b.remembered};
   const statuses=['busy','denied','invalid','cancelled','approval-timeout','approval-unavailable','unavailable','conflict'];
   return {status:typeof b.status==='string'&&statuses.includes(b.status)?b.status:'unavailable'} as AiApprovalModeResult;
  },
  async supported(){try{const {response}=await providerRequest('read',{},JSON_TIMEOUT);return response.status!==404;}catch{return true;}},
  async read(){const {response,b}=await providerRequest('read',{},JSON_TIMEOUT);if(!response.ok||b.status!=='ready')throw Error('配置读取未确认');return state(b.state);},
  async save(catalog,edits,expectedRevision,options){
   const {response,b}=await providerRequest('save',{catalog,edits,expectedRevision},90_000,options);
   if(response.ok&&b.status==='ready')return {status:'ready',state:state(b.state)};
   const statuses=['conflict','denied','invalid','unavailable','unknown','cancelled','approval-timeout','approval-unavailable'];
   return {status:typeof b.status==='string'&&statuses.includes(b.status)?b.status:'unavailable'} as AiProviderSettingsSaveResult;
  },
  async probe(q,options){
   const {response,b}=await providerRequest('probe',{probe:q},110_000,options);
   if(response.ok&&b.status==='ready'){
    if(b.operation==='test'&&q.operation==='test')return {status:'ready',operation:'test',...(typeof b.adapterId==='string'&&/^[a-z0-9][a-z0-9.-]{0,100}$/.test(b.adapterId)?{adapterId:b.adapterId}:{})};
    if(b.operation==='discover'&&q.operation==='discover'&&Array.isArray(b.models)&&b.models.length<=512&&b.models.every(m=>typeof m==='string'&&m.length<=256&&!!m.trim()))return {status:'ready',operation:'discover',models:b.models as string[]};
    throw Error('连接结果异常');
   }
   const statuses:readonly AiProviderProbeFailure[]=['denied','cancelled','approval-timeout','approval-unavailable','conflict','invalid','missing-key','auth','forbidden','not-found','rate-limit','payment','network','timeout','protocol','provider','unavailable','limit','busy'];
   const diagnostic=parseAiProviderProbeDiagnostic(b.diagnostic);
   return {status:typeof b.status==='string'&&statuses.includes(b.status as AiProviderProbeFailure)?b.status:'unavailable',...(diagnostic?{diagnostic}:{})} as AiProviderProbeResult;
  }
 };
 const send=async(ref:AiConversation,profileId:string,content:string,emit:(event:AiTurnEvent)=>void,signal:AbortSignal,displayName?:string,stopSignal?:AbortSignal,images?:readonly AiImageWire[]):Promise<AiTurnResult>=>{
   let reader:ReadableStreamDefaultReader<Uint8Array>|undefined;
   const forced=new AbortController(),transportSignal=AbortSignal.any([signal,forced.signal]);
   let requestId:string|null=null,tokenForRun:string|undefined,stopRequested=false,cancelStarted=false,finished=false;
   let stopTimer:ReturnType<typeof setTimeout>|undefined;
   // Cancellation acknowledgement is not a durable terminal. Keep reading
   // the admitted stream, using its exact original client token.
   const sendCancel=()=>{
    if(finished||cancelStarted||!stopRequested||!requestId||!tokenForRun||transportSignal.aborted)return;
    cancelStarted=true;
    const id=requestId,t=tokenForRun;
    void (async()=>{
     try{
      ensure();
      const response=await request('cancel',{...ref,requestId:id},t,AbortSignal.any([transportSignal,AbortSignal.timeout(5000)]));
      ensure();
      const body=object(await response.json());
      if(!response.ok||body.status!=='cancelled')throw Error('取消未确认');
     }catch{/* bounded wait for original terminal, then disconnect; no replay */}
    })();
   };
   const onStop=()=>{
    if(finished||stopRequested)return;
    stopRequested=true;
    stopTimer=setTimeout(()=>forced.abort(),10000);
    sendCancel();
   };
   stopSignal?.addEventListener('abort',onStop,{once:true});
   if(stopSignal?.aborted)onStop();
   try{
    if(signal.aborted||stopRequested)return {status:'cancelled'};
    await ensureHost();const t=await token();ensure();if(signal.aborted||stopRequested)return {status:'cancelled'};
    tokenForRun=t;
    const r=await request(images===undefined?'send':'send-images',{...ref,profileId,content,...(displayName===undefined?{}:{turnProtocol:1,displayName}),...(images===undefined?{}:{imageProtocol:1,...(images.length?{images}:{})})},t,transportSignal);
    if(images!==undefined&&!r.headers.get('content-type')?.startsWith('application/x-ndjson')){
     const z=object(await r.json());ensure();return typeof z.status==='string'&&terminal.has(z.status)&&z.status!=='completed'?{status:z.status as AiTurnResult['status'],...(typeof z.code==='string'&&/^[a-z][a-z0-9-]{0,63}$/.test(z.code)?{code:z.code}:{})}:{status:'unavailable'};
    }
    if(!r.ok||!r.body||!r.headers.get('content-type')?.startsWith('application/x-ndjson'))return {status:'unavailable'};
    reader=r.body.getReader();
    const decoder=new TextDecoder('utf-8',{fatal:true});let buffer='',total=0,result:AiTurnResult|null=null;
    let committed=false,userCommitted=false;
    const event=(e:AiTurnEvent)=>emit(e);
    while(true){
     ensure();const part=await reader.read();ensure();
     if(part.done){buffer+=decoder.decode();break;}
     total+=part.value.byteLength;if(total>4*1024*1024)throw Error('stream limit');
     buffer+=decoder.decode(part.value,{stream:true});
     let i:number;
     while((i=buffer.indexOf('\n'))>=0){
      const line=buffer.slice(0,i);buffer=buffer.slice(i+1);
      if(!line||line.length>512*1024||result)throw Error('stream protocol');
      const f=object(JSON.parse(line));
      if(f.type==='accepted'&&!requestId&&uuid(f.requestId)&&(displayName===undefined?f.turnProtocol===undefined:f.turnProtocol===1)&&(images===undefined?f.imageProtocol===undefined:f.imageProtocol===1)){requestId=f.requestId;event({type:'accepted',requestId});sendCancel();continue;}
      if(!requestId)throw Error('stream admission');
      if(f.type==='result'){
       const z=object(f.result);
       if(typeof z.status!=='string'||!terminal.has(z.status)||z.status==='completed'&&!committed)throw Error('stream completion');
       result={status:z.status as AiTurnResult['status'],...(images!==undefined&&typeof z.code==='string'&&/^[a-z][a-z0-9-]{0,63}$/.test(z.code)?{code:z.code}:{})};continue;
      }
      if(f.type!=='event')throw Error('stream event');
      const v=object(f.event);
      if(v.version!==1)throw Error('stream version');
      if(v.type==='message-accepted'){if(userCommitted)throw Error('duplicate user');userCommitted=true;event({type:'user-committed'});}
      else if(v.type==='assistant-committed'){if(!userCommitted||committed)throw Error('invalid commit');committed=true;event({type:'assistant-committed'});}
      else if(v.type==='model'){
       const model=object(v.event);
       if(model.type==='delta'){
        if(!userCommitted||committed||typeof model.text!=='string')throw Error('invalid delta');
        event({type:'delta',text:model.text});
       }
      }
     }
     if(buffer.length>512*1024)throw Error('frame limit');
    }
    if(buffer||!result)throw Error('incomplete stream');
    return result;
   }catch{return {status:signal.aborted?'cancelled':'unavailable'};}
   finally{
    finished=true;stopSignal?.removeEventListener('abort',onStop);if(stopTimer!==undefined)clearTimeout(stopTimer);
    forced.abort();try{await reader?.cancel();}catch{/* disconnect on lifecycle abort or unconfirmed transport */}reader?.releaseLock();
   }
 };
 const supportsTurns=async(projectId:string,signal?:AbortSignal):Promise<boolean>=>{
  signal?.throwIfAborted();await ensureHost();const t=await token();ensure();signal?.throwIfAborted();
  const timeout=AbortSignal.timeout(JSON_TIMEOUT);
  const r=await request('turn-capabilities',{projectId},t,signal?AbortSignal.any([signal,timeout]):timeout);ensure();signal?.throwIfAborted();
  if(r.status===404)return false;
  const b=object(await r.json());ensure();signal?.throwIfAborted();
  if(!r.ok||b.status!=='ready'||b.turnProtocol!==1)throw Error('会话协议未确认');
  return true;
 };
 const supportsImageTurns=async(projectId:string,signal?:AbortSignal):Promise<boolean>=>{
  signal?.throwIfAborted();await ensureHost();const t=await token();ensure();signal?.throwIfAborted();
  const deadline=AbortSignal.timeout(JSON_TIMEOUT);
  const response=await request('turn-capabilities',{projectId},t,signal?AbortSignal.any([signal,deadline]):deadline);
  ensure();signal?.throwIfAborted();
  if(response.status===404)return false;
  const b=object(await response.json());ensure();signal?.throwIfAborted();
  if(!response.ok||b.status!=='ready'||b.turnProtocol!==1||b.imageProtocol!==undefined&&b.imageProtocol!==1)throw Error('图片协议未确认');
  return b.imageProtocol===1;
 };
 function imageParts(value:unknown,allowEmpty=false):readonly AiImageWire[]{
  if(!Array.isArray(value)||(!allowEmpty&&!value.length)||value.length>AI_IMAGE_INPUT_MAX_COUNT)throw Error('图片附件格式异常');
  let total=0;
  return Object.freeze(value.map(raw=>{
   const p=object(raw);
   if(Object.keys(p).length!==2||!isAiImageMime(p.mimeType)||typeof p.base64!=='string')throw Error('图片附件格式异常');
   const b=p.base64,n=b.length;
   if(!n||n%4||n>4*Math.ceil(AI_IMAGE_INPUT_MAX_BYTES/3))throw Error('图片附件大小异常');
   const pad=b.endsWith('==')?2:b.endsWith('=')?1:0,bytes=n/4*3-pad;
   if(bytes<1||bytes>AI_IMAGE_INPUT_MAX_BYTES||(total+=bytes)>AI_IMAGE_INPUT_TOTAL_BYTES)throw Error('图片附件大小异常');
   for(let i=0;i<n-pad;i++){const c=b.charCodeAt(i);if(!(c>=65&&c<=90||c>=97&&c<=122||c>=48&&c<=57||c===43||c===47))throw Error('图片附件编码异常');}
   return Object.freeze({mimeType:p.mimeType,base64:b});
  }));
 }
 const port:AiClientPort={
  explicitStop:true,providerSettings,adapterPlugins,
  imageTurns:{
   supports:supportsImageTurns,
   async send(ref,profileId,content,images,emit,signal,stopSignal){
    try{
     if(signal.aborted||stopSignal?.aborted)return {status:'cancelled'};
     const name=readDisplayName(),parts=imageParts(images,true);
     if(!await supportsImageTurns(ref.projectId,signal))return {status:'unavailable'};
     return await send(ref,profileId,content,emit,signal,name,stopSignal,parts);
    }catch{return {status:signal.aborted?'cancelled':'unavailable'};}
   },
   async read(ref){
    if(!await supportsImageTurns(ref.projectId))throw Error('图片协议未确认');
    const b=await guardedJson('read-image-turns',ref);return parseAiTurnHistory({revision:b.revision,turns:b.turns},true);
   },
   async readImages(ref,revision){
    if(!Number.isSafeInteger(revision)||revision<1||revision>512||!await supportsImageTurns(ref.projectId))throw Error('图片协议未确认');
    const b=await guardedJson('read-turn-images',{...ref,revision});return imageParts(b.images,true);
   }
  },
  sessionTitles:{
   async list(projectId,projectDataId,sessionIds){
    await ensureHost();const t=await token();ensure();
    const r=await request('session-titles',{projectId,projectDataId,sessionIds},t,AbortSignal.timeout(JSON_TIMEOUT));ensure();
    if(r.status===404)return null;
    const rows=parseTitlePage(await r.json(),projectDataId,sessionIds);ensure();
    if(!r.ok||!rows)throw Error('会话标题未确认');return rows;
   },
   async rename(ref,edit){
    try{await ensureHost();const t=await token();ensure();
     const r=await request('rename-session',{...ref,rename:edit},t,AbortSignal.timeout(JSON_TIMEOUT));ensure();
     if(r.status===404)return {status:'unavailable'};
     const result=parseTitleEdit(await r.json(),edit);ensure();
     if(!result||((result.status==='committed'||result.status==='duplicate')&&!r.ok))return {status:'unknown'};
     return result;
    }catch{return {status:'unknown'};}
   }
  },
  modelVisuals:{
   revision:()=>visualRevision,
   subscribe(listener){visualListeners.add(listener);return ()=>{visualListeners.delete(listener);};},
   async list(projectId){
    await ensureHost();const t=await token();ensure();
    const r=await request('model-visuals',{projectId},t,AbortSignal.timeout(JSON_TIMEOUT));ensure();
    if(r.status===404)return [];
    const b=object(await r.json());ensure();
    const rows=parseAiModelVisuals(b.visuals);
    if(!r.ok||b.status!=='ready'||!rows)throw Error('模型图标未确认');
    return rows;
   }
  },
  turns:{
   async read(ref){
    if(!await supportsTurns(ref.projectId))return legacyAiTurnHistory(await port.read(ref));
    const b=await guardedJson('read-turns',ref);
    return parseAiTurnHistory({revision:b.revision,turns:b.turns});
   },
   async send(ref,profileId,content,emit,signal,stopSignal){
    try{
     if(signal.aborted||stopSignal?.aborted)return {status:'cancelled'};
     const name=readDisplayName();
     const extended=await supportsTurns(ref.projectId,signal);
     return await send(ref,profileId,content,emit,signal,extended?name:undefined,stopSignal);
    }catch{return {status:signal.aborted?'cancelled':'unavailable'};}
   }
  },
  async projectAuthorization(signal){
   const requestSignal=AbortSignal.any([signal,AbortSignal.timeout(JSON_TIMEOUT)]);
   requestSignal.throwIfAborted();
   if(!allowed())return {status:'unavailable'};
   const t=await token(requestSignal);
   requestSignal.throwIfAborted();ensure();
   const r=await request(AI_PROJECT_AUTHORIZATION_READ_ACTION,{},t,requestSignal);
   requestSignal.throwIfAborted();ensure();
   if(r.status===403||r.status===404||r.status===501)return {status:'unavailable'};
   if(!r.ok)throw Error('无法确认 AI 项目授权状态');
   const view=parseAiProjectAuthorizationRead(await r.json());
   requestSignal.throwIfAborted();ensure();
   if(!view)throw Error('AI 项目授权响应异常');
   return view;
  },
  async projectAuthorizationManage(signal){
   const requestSignal=AbortSignal.any([signal,AbortSignal.timeout(JSON_TIMEOUT)]);
   requestSignal.throwIfAborted();
   if(!allowed())return {status:'unavailable'};
   const t=await token(requestSignal);
   requestSignal.throwIfAborted();ensure();
   const r=await request(AI_PROJECT_AUTHORIZATION_MANAGE_ACTION,{},t,requestSignal);
   requestSignal.throwIfAborted();ensure();
   if(r.status===403||r.status===404||r.status===501||r.status===503)return {status:'unavailable'};
   if(!r.ok)throw Error('无法读取项目授权管理状态');
   const view=parseAiProjectGrantManage(await r.json());
   requestSignal.throwIfAborted();ensure();
   if(!view)throw Error('项目授权管理响应异常');
   return view;
  },
  async projectAuthorizationEdit(edit){
   const parsed=parseAiProjectGrantEdit({expectedRevision:edit.expectedRevision,projectId:edit.projectId,operation:edit.operation});
   if(!parsed)throw Error('项目授权请求无效');
   if(!allowed())return 'unavailable';
   const t=await token();
   ensure();
   const r=await request(AI_PROJECT_AUTHORIZATION_EDIT_ACTION,parsed,t,AbortSignal.timeout(APPROVAL_TIMEOUT));
   ensure();
   const outcome=parseAiProjectGrantOutcome(object(await r.json()).status);
   if(!outcome)throw Error('项目授权结果未确认');
   return outcome;
  },
  async availability(){
   try{if(!allowed())return 'not-allowed';}catch{return 'not-allowed';}
   return await probeAiHostAvailability()?'available':'unavailable';
  },
  async projects(){
   const b=await guardedJson('projects',{});
   if(!Array.isArray(b.projectIds)||b.projectIds.length>128||
      !b.projectIds.every(id=>typeof id==='string'&&id.length>0&&id.length<=128)||
      new Set(b.projectIds).size!==b.projectIds.length)throw Error('AI 项目授权列表异常');
   const permitted=new Set(b.projectIds as string[]);
   const projects=await live.listProjects();ensure();
   return projects.filter(p=>p.status==='READY'&&permitted.has(p.projectId)).map(p=>({projectId:p.projectId,name:p.name}));
  },
  async list(projectId){
   const b=await guardedJson('list',{projectId});
   if(!(b.projectDataId===null||uuid(b.projectDataId))||!Array.isArray(b.sessionIds)||!b.sessionIds.every(uuid)||b.sessionIds.length>256)throw Error('会话索引异常');
   if(b.selectionScope!==undefined&&(typeof b.selectionScope!=='string'||!/^[a-f0-9]{64}$/.test(b.selectionScope)))throw Error('选择作用域异常');
   return {projectDataId:b.projectDataId,sessionIds:b.sessionIds,...(typeof b.selectionScope==='string'?{selectionScope:b.selectionScope}:{})};
  },
  async create(projectId){return refOf((await guardedJson('create',{projectId})).ref,projectId);},
  async read(ref){
   const b=await guardedJson('read',ref);
   if(!Array.isArray(b.messages)||b.messages.length>512)throw Error('历史记录异常');
   return b.messages.map((v):AiMessage=>{const m=object(v);if((m.role!=='user'&&m.role!=='assistant')||typeof m.content!=='string')throw Error('消息格式异常');return {role:m.role,content:m.content};});
  },
  async models(projectId){
   const b=await guardedJson('models',{projectId});
   if(!Array.isArray(b.profiles)||b.profiles.length>32)throw Error('模型列表异常');
   const profiles=b.profiles.map((v):AiProfile=>{const p=object(v);if(typeof p.id!=='string'||typeof p.label!=='string'||typeof p.model!=='string'||p.supportsImages!==undefined&&typeof p.supportsImages!=='boolean')throw Error('模型格式异常');return {id:p.id,label:p.label,model:p.model,...(p.supportsImages===true?{supportsImages:true}:{}),...(Object.hasOwn(p,'inputLimits')?{inputLimits:parseAiInputLimits(p.inputLimits)}:{})};});
   if(b.groups===undefined)return profiles;
   if(!Array.isArray(b.groups)||b.groups.length>32)throw Error('服务商分组异常');
   const byId=new Map<string,{providerId:string;providerName:string}>(),groups=new Set<string>();
   for(const value of b.groups){
    const g=object(value);
    if(typeof g.id!=='string'||!g.id||g.id.length>128||groups.has(g.id)||typeof g.name!=='string'||!g.name.trim()||g.name.length>128||!Array.isArray(g.modelIds)||g.modelIds.length>32)throw Error('服务商分组异常');
    groups.add(g.id);
    for(const id of g.modelIds){if(typeof id!=='string'||!profiles.some(p=>p.id===id)||byId.has(id))throw Error('模型分组异常');byId.set(id,{providerId:g.id,providerName:g.name});}
   }
   if(profiles.some(p=>!byId.has(p.id)))throw Error('模型分组缺失');
   return profiles.map(p=>({...p,...byId.get(p.id)!}));
  },
  async modelCatalog(projectId){return parseAiCatalog((await guardedJson('model-catalog',{projectId})).catalog);},
  async modelCatalogState(projectId){
   const b=await guardedJson('model-catalog-state',{projectId});
   if(typeof b.revision!=='string'||!/^[a-f0-9]{64}$/.test(b.revision)||typeof b.activeCount!=='number'||!Number.isInteger(b.activeCount)||b.activeCount<0||b.activeCount>32||typeof b.pending!=='boolean'||typeof b.canStage!=='boolean')throw Error('目录状态未确认');
   return {catalog:parseAiCatalog(b.catalog),revision:b.revision,activeCount:b.activeCount,pending:b.pending,canStage:b.canStage};
  },
  async stageModelCatalog(projectId,catalog,expectedRevision){
   const result=await guardedJson('model-catalog-stage',{projectId,catalog:parseAiCatalog(catalog),...(expectedRevision===undefined?{}:{expectedRevision})});
   if(result.restartRequired!==true)throw Error('配置保存结果未确认');
  },
  async credentialStatus(projectId,profileId){const b=await guardedJson('credential-status',{projectId,profileId});if(typeof b.configured!=='boolean')throw Error('凭据状态异常');return b.configured;},
  async setCredential(projectId,profileId,secret){await guardedJson('credential-set',{projectId,profileId,secret});},
  async clearCredential(projectId,profileId){await guardedJson('credential-clear',{projectId,profileId});},
  async testConnection(projectId,profileId){await guardedJson('connection-test',{projectId,profileId});},
  send:(ref,profileId,content,emit,signal,stopSignal)=>send(ref,profileId,content,emit,signal,undefined,stopSignal),
 };
 return port;
}
