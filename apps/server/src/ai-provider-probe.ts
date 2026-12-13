/** Host-only draft probes. No project data, no writes, no automatic redirects. */
import {canonicalAiBaseUrl,type AiProviderV2} from '../../../packages/contracts/ai-provider-catalog.ts';
import {normalizeAiEndpoint} from '../../../packages/contracts/ai-model-catalog.ts';
import {AI_PROVIDER_NETWORK_CODES,type AiProviderNetworkCode,type AiProviderProbeDiagnostic,type AiProviderProtocolCode} from '../../../packages/contracts/ai-provider-settings.ts';
import type {AiProviderProbeRequest,AiProviderProbeResult,AiProviderProbeFailure,AiProviderOperationPhase,AiProviderApprovalMode} from '../../../packages/contracts/ai-provider-settings.ts';
import {providerCredentialTarget} from '../../../packages/ai/provider-model-config.ts';
import type {ChatAdapterResolver} from '../../../packages/ai/adapters/registry.ts';
import {createChatCompletionsAdapter,ChatProtocolError} from '../../../packages/ai/chat-completions-adapter.ts';
import {ModelServiceError} from '../../../packages/ai/model-service.ts';
import type {createApprovedProviderStore} from './ai-approved-provider-store.ts';
import type {ProviderApprovalOutcome} from './ai-provider-native-approval.ts';
type Store=Pick<ReturnType<typeof createApprovedProviderStore>,'snapshot'>;
export type ProbeApprovalDetails={readonly operation:'discover'|'test';readonly endpoint:string;readonly providerId:string;readonly modelId?:string;readonly credentialSource:'draft'|'saved'};
type Deps={store:Store;approvalMode?:AiProviderApprovalMode;authorize:()=>boolean;approve:(details:ProbeApprovalDetails,signal:AbortSignal)=>Promise<ProviderApprovalOutcome>;fetcher?:typeof fetch;timeoutMs?:number;adapterResolver?:ChatAdapterResolver};
const validId=(v:unknown):v is string=>typeof v==='string'&&/^[a-zA-Z0-9._-]{1,128}$/.test(v);
const modelId=(v:unknown):v is string=>typeof v==='string'&&!!v.trim()&&v.length<=256&&!/[\u0000-\u001f\u007f]/.test(v);
const keyOK=(v:unknown):v is string=>typeof v==='string'&&/^[\x21-\x7e]{1,2560}$/.test(v);
const exact=(v:unknown,fields:string[]):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===fields.length&&fields.every(k=>Object.hasOwn(v,k));
const failure=(status:AiProviderProbeFailure):AiProviderProbeResult=>({status});
function parse(raw:unknown):AiProviderProbeRequest{
 if(!raw||typeof raw!=='object')throw Error('invalid');
 const q=raw as Record<string,unknown>;
 const common=['providerId','protocol','baseUrl','expectedRevision','credential','operation'];
 if(!exact(q,q.operation==='test'?[...common,'modelId']:common)||!validId(q.providerId)||q.protocol!=='openai-chat-completions'||
 !(q.expectedRevision===null||typeof q.expectedRevision==='string'&&q.expectedRevision.length<=256)||
 !(q.operation==='discover'||q.operation==='test')||(q.operation==='test'&&!modelId(q.modelId)))throw Error('invalid');
 const c=q.credential;
 if(!(exact(c,['source'])&&c.source==='saved'||exact(c,['source','secret'])&&c.source==='draft'&&keyOK(c.secret)))throw Error('invalid');
 return Object.freeze({...q,baseUrl:canonicalAiBaseUrl(q.baseUrl),credential:Object.freeze({...c})}) as AiProviderProbeRequest;
}
/** Traverse only a bounded error cause tree and emit fixed allowlisted codes. */
export function networkCode(error:unknown):AiProviderNetworkCode{
 const queue=[error],seen=new Set<unknown>();
 for(let i=0;i<queue.length&&i<16;i++){
  const e=queue[i];if(!e||typeof e!=='object'||seen.has(e))continue;seen.add(e);
  try{const v=e as {code?:unknown;cause?:unknown;errors?:unknown};
   const code=AI_PROVIDER_NETWORK_CODES.find(c=>c===v.code);if(code)return code;
   queue.push(v.cause);if(Array.isArray(v.errors))queue.push(...v.errors.slice(0,8));
  }catch{/* untrusted exception fields never leave Host */}
 }
 return 'UNKNOWN_NETWORK';
}
function httpStatus(status:number):AiProviderProbeFailure{
 return status===401?'auth':status===403?'forbidden':status===404?'not-found':status===429?'rate-limit':status===402?'payment':'provider';
}
function abortable<T>(p:Promise<T>,signal:AbortSignal):Promise<T>{
 return new Promise((resolve,reject)=>{
  const stop=()=>{cleanup();reject(Error('aborted'));};
  const cleanup=()=>signal.removeEventListener('abort',stop);
  signal.addEventListener('abort',stop,{once:true});
  p.then(v=>{cleanup();resolve(v);},e=>{cleanup();reject(e);});
  if(signal.aborted)stop();
 });
}
export function createProviderProbe(deps:Deps){
 const approvalMode=deps.approvalMode??'strict';
 if(approvalMode!=='strict'&&approvalMode!=='personal')throw Error('invalid approval mode');
 let busy=false;
 const timeout=deps.timeoutMs??30000;
 if(!Number.isSafeInteger(timeout)||timeout<1||timeout>120000)throw Error('invalid timeout');
 const allowed=()=>{try{return deps.authorize()===true;}catch{return false;}};
 return async(raw:unknown,signal:AbortSignal,onPhase?:(phase:AiProviderOperationPhase)=>void):Promise<AiProviderProbeResult>=>{
  if(!allowed())return failure('denied');
  if(signal.aborted)return failure('cancelled');
  if(busy)return failure('busy');
  let q:AiProviderProbeRequest;
  try{q=parse(raw);}catch{return failure('invalid');}
  busy=true;
  const controller=new AbortController();
  const forward=()=>controller.abort();
  signal.addEventListener('abort',forward,{once:true});
  if(signal.aborted)controller.abort();
  let timer:ReturnType<typeof setTimeout>|undefined,revoked:ReturnType<typeof setInterval>|undefined;
  let expired=false,secret='',remoteFailure:AiProviderProbeFailure|undefined;
  let started:number|undefined,receivedStatus:number|undefined,transportCode:AiProviderNetworkCode|undefined,protocolCode:AiProviderProtocolCode|undefined,adapterId:string|undefined;
  const diagnosed=(status:AiProviderProbeFailure):AiProviderProbeResult=>{
   if(started===undefined)return failure(status);
   const diagnostic:AiProviderProbeDiagnostic={...(adapterId?{adapterId}:{}),elapsedMs:Math.min(600_000,Math.max(0,Math.round(performance.now()-started))),...(receivedStatus!==undefined?{httpStatus:receivedStatus}:{}),...(status==='network'&&transportCode?{networkCode:transportCode}:{}),...(status==='protocol'&&protocolCode?{protocolCode}:{})};
   return {status,diagnostic};
  };
  const protocolFailure=(code:AiProviderProtocolCode)=>{protocolCode=code;return diagnosed('protocol');};
  const check=()=>{if(!allowed()||controller.signal.aborted)throw Error('cancelled');};
  try{
   const before=deps.store.snapshot();
   if((before?.revision??null)!==q.expectedRevision)return failure('conflict');
   const saved=before?.catalog.providers.find(p=>p.id===q.providerId);
   const endpoint=q.operation==='discover'?q.baseUrl+'/models':normalizeAiEndpoint(q.baseUrl,'base');
   if(q.credential.source==='saved'&&(!saved||saved.protocol!==q.protocol||saved.baseUrl!==q.baseUrl))return failure('missing-key');
   const details=Object.freeze({operation:q.operation,endpoint,providerId:q.providerId,credentialSource:q.credential.source,...(q.operation==='test'?{modelId:q.modelId}:{})});
   check();
   revoked=setInterval(()=>{if(!allowed())controller.abort();},100);
   if(approvalMode==='strict'){
    onPhase?.('approval');
    const approval=await abortable(deps.approve(details,controller.signal),controller.signal);
    if(approval!==true)return failure(approval===false?'cancelled':approval);
   }
   check();
   const current=deps.store.snapshot();
   if((current?.revision??null)!==q.expectedRevision)return failure('conflict');
   if(q.credential.source==='draft')secret=q.credential.secret;
   else if(current&&saved)secret=current.vault.read(providerCredentialTarget(current.storeScope,saved as AiProviderV2))??'';
   if(!keyOK(secret))return failure('missing-key');
   check();
   onPhase?.('connecting');
   started=performance.now();
   timer=setTimeout(()=>{expired=true;controller.abort();},timeout);
   const fetcher:typeof fetch=async(input,init)=>{
    check();
    let r:Response;
    try{r=await abortable((deps.fetcher??fetch)(input,{...init,redirect:'error',signal:controller.signal}),controller.signal);}catch(e){transportCode=networkCode(e);throw new ModelServiceError('network');}
    receivedStatus=r.status>=100&&r.status<=599?r.status:undefined;
    if(!r.ok)remoteFailure=httpStatus(r.status);
    return r;
   };
   if(q.operation==='test'){
    const selected=deps.adapterResolver?.(new URL(endpoint),q.modelId);adapterId=selected?.id;
    const adapter=createChatCompletionsAdapter(endpoint,fetcher,selected?()=>selected:undefined);
    const iterator=adapter.stream({model:q.modelId,messages:[{role:'user',content:'Reply with OK.'}],credential:secret,signal:controller.signal})[Symbol.asyncIterator]();
    let output=0;
    try{
     while(true){check();const next=await abortable(Promise.resolve(iterator.next()),controller.signal);if(next.done)break;
      output+=Buffer.byteLength(next.value);if(output>65536)return diagnosed('limit');}
    }finally{void iterator.return?.().catch(()=>{});}
    check();if(!output){protocolCode='SSE_EMPTY_ANSWER';return diagnosed('protocol');}
    if((deps.store.snapshot()?.revision??null)!==q.expectedRevision)return failure('conflict');
    return {status:'ready',operation:'test',...(adapterId?{adapterId}:{})};
   }
   const r=await fetcher(endpoint,{method:'GET',headers:{Authorization:'Bearer '+secret,Accept:'application/json'}});
   if(!r.ok){void r.body?.cancel().catch(()=>{});return diagnosed(remoteFailure??'provider');}
   if(!r.body||!r.headers.get('content-type')?.toLowerCase().startsWith('application/json')){void r.body?.cancel().catch(()=>{});return protocolFailure(!r.body?'MODELS_NO_BODY':'MODELS_CONTENT_TYPE');}
   const reader=r.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true});
   let bytes=0,body='';
   try{
    while(true){check();const part=await abortable(reader.read(),controller.signal);if(part.done)break;
     bytes+=part.value.byteLength;if(bytes>1024*1024)return diagnosed('limit');
     body+=decoder.decode(part.value,{stream:true});}
    body+=decoder.decode();
   }catch(e){if(controller.signal.aborted)throw e;return protocolFailure('MODELS_STREAM_READ');}finally{void reader.cancel().catch(()=>{});reader.releaseLock();}
   let data:unknown;
   try{data=JSON.parse(body);}catch{return protocolFailure('MODELS_INVALID_JSON');}
   if(!data||typeof data!=='object'||!Array.isArray((data as {data?:unknown}).data))return protocolFailure('MODELS_INVALID_SHAPE');
   const rows=(data as {data:unknown[]}).data;
   const ids=new Set<string>();
   for(const row of rows){
    const id=row&&typeof row==='object'?(row as {id?:unknown}).id:undefined;
    if(!modelId(id)||id.includes(secret))return protocolFailure('MODELS_INVALID_ID');
    ids.add(id);if(ids.size>512)return diagnosed('limit');
   }
   check();if((deps.store.snapshot()?.revision??null)!==q.expectedRevision)return failure('conflict');
   return {status:'ready',operation:'discover',models:Object.freeze([...ids])};
  }catch(e){
   if(expired)return diagnosed('timeout');
   if(!allowed())return failure('denied');
   if(controller.signal.aborted)return failure('cancelled');
   if(remoteFailure)return diagnosed(remoteFailure);
   if(e instanceof ChatProtocolError)protocolCode=e.protocolCode;
   if(e instanceof ModelServiceError)return diagnosed(e.code==='limit'?'limit':e.code==='protocol'?'protocol':e.code==='network'?'network':'provider');
   return diagnosed('unavailable');
  }finally{
   if(timer)clearTimeout(timer);if(revoked)clearInterval(revoked);
   signal.removeEventListener('abort',forward);controller.abort();busy=false;secret='';
  }
 };
}
