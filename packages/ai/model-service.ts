/**
 * Host-side shared model contract. No workspace or tool privileges.
 * Image bytes are resolved by trusted Host code; renderers never provide provider URLs.
 */
import {randomUUID} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import {modelRequestParameters,type ModelRequestParameters} from './model-request-parameters.ts';
import {effectiveModelTimeout,AI_MODEL_DEFAULT_TIMEOUT_MS,AI_MODEL_HARD_TIMEOUT_MS,parseAiInputLimits,draftFitsAiInput,type AiInputLimits} from '../contracts/ai-local-model-limits.ts';
import {parseNormalizedProviderUsage,type RunMetrics,type ProviderUsage} from '../contracts/ai-run-metrics.ts';
export type ModelImageMime='image/jpeg'|'image/png'|'image/webp';
export type ModelContentPart=
 | Readonly<{type:'text';text:string}>
 | Readonly<{type:'image';mimeType:ModelImageMime;data:Uint8Array}>;
export type ModelMessageContent=string|readonly ModelContentPart[];
export interface ModelMessage {
 readonly role:'user'|'assistant'|'system';
 readonly content:ModelMessageContent;
}
export interface ModelProfile {
 readonly id:string;
 readonly label:string;
 readonly model:string;
 readonly adapterId:string;
 readonly credentialId:string;
 /** Set only from trusted Host-approved model metadata. Missing means text-only. */
 readonly supportsImages?:boolean;
}
export type ModelFailure='configuration'|'permission'|'capability'|'network'|'provider'|'protocol'|'limit'|'timeout'|'cancelled';
export class ModelServiceError extends Error {
 readonly code:ModelFailure;
 constructor(code:ModelFailure){super(code);this.code=code;}
}
export interface ModelAdapter {
 stream(input:{model:string;messages:readonly ModelMessage[];credential:string;signal:AbortSignal;parameters?:ModelRequestParameters;reportUsage?:(usage:ProviderUsage)=>void}):AsyncIterable<string>;
}
export type ModelEvent =
 | {readonly version:1;readonly runId:string;readonly sequence:number;readonly type:'started'}
 | {readonly version:1;readonly runId:string;readonly sequence:number;readonly type:'delta';readonly text:string}
 | {readonly version:1;readonly runId:string;readonly sequence:number;readonly type:'completed'}
 | {readonly version:1;readonly runId:string;readonly sequence:number;readonly type:'failed';readonly code:ModelFailure}
 | {readonly version:1;readonly runId:string;readonly sequence:number;readonly type:'cancelled'};
export interface ModelRunConfiguration {readonly parameters:ModelRequestParameters;readonly timeoutMs:number|null;readonly inputLimits?:AiInputLimits}
export interface ModelServiceDeps {
 readonly profiles:readonly ModelProfile[];
 readonly adapters:ReadonlyMap<string,ModelAdapter>;
 readonly credential:(id:string)=>Promise<string|null>;
 readonly allow:(actorId:string,profileId:string)=>boolean;
 readonly timeoutMs?:number;
 /** Trusted configuration only; never sourced from message or renderer input. */
 readonly requestParameters?:(profileId:string)=>ModelRequestParameters;
 /** Alternative unified configuration snapshot, evaluated once before credential access. */
 readonly runConfiguration?:(profileId:string)=>ModelRunConfiguration;
 readonly clock?:{readonly now:()=>number;readonly utc:()=>string};
}
const MAX_MESSAGES=128,MAX_TEXT_INPUT=256*1024,MAX_IMAGE_BYTES=5*1024*1024,MAX_TOTAL_IMAGE_BYTES=10*1024*1024;
const MAX_IMAGES=8,MAX_IMAGES_PER_MESSAGE=4,MAX_PARTS_PER_MESSAGE=32,MAX_OUTPUT=64*1024,MAX_RUNS=4;
const id=(v:unknown):v is string=>typeof v==='string'&&/^[a-zA-Z0-9._-]{1,128}$/.test(v);
function wellFormed(s:string):boolean{
 for(let i=0;i<s.length;i++){
  const c=s.charCodeAt(i);
  if(c>=0xd800&&c<=0xdbff){const n=s.charCodeAt(++i);if(!(n>=0xdc00&&n<=0xdfff))return false;}
  else if(c>=0xdc00&&c<=0xdfff)return false;
 }
 return true;
}
function exactDataRecord(value:unknown,keys:readonly string[]):value is Record<string,unknown>{
 if(!value||typeof value!=='object'||Array.isArray(value))return false;
 const proto=Object.getPrototypeOf(value);
 if(proto!==Object.prototype&&proto!==null||Reflect.ownKeys(value).length!==keys.length)return false;
 return keys.every(key=>{const d=Object.getOwnPropertyDescriptor(value,key);return !!d&&'value' in d&&d.enumerable;});
}
function ascii(data:Uint8Array,offset:number,value:string):boolean{
 for(let i=0;i<value.length;i++)if(data[offset+i]!==value.charCodeAt(i))return false;
 return true;
}
function imageSignature(mime:unknown,data:Uint8Array):mime is ModelImageMime{
 if(mime==='image/png')return data.byteLength>=24&&data[0]===0x89&&data[1]===0x50&&data[2]===0x4e&&data[3]===0x47&&data[4]===0x0d&&data[5]===0x0a&&data[6]===0x1a&&data[7]===0x0a&&ascii(data,12,'IHDR');
 if(mime==='image/jpeg')return data.byteLength>=4&&data[0]===0xff&&data[1]===0xd8&&data[2]===0xff;
 if(mime==='image/webp')return data.byteLength>=12&&ascii(data,0,'RIFF')&&ascii(data,8,'WEBP');
 return false;
}
function normalize(messages:readonly ModelMessage[],supportsImages:boolean,limits?:AiInputLimits):readonly ModelMessage[]{
 if(!Array.isArray(messages)||messages.length===0||messages.length>(limits?.context.maxMessages??MAX_MESSAGES))throw new ModelServiceError('limit');
 let textBytes=0,imageBytes=0,imageCount=0;
 const normalized:readonly ModelMessage[]=messages.map((m:ModelMessage)=>{
  if(!m||!['user','assistant','system'].includes(m.role))throw new ModelServiceError('protocol');
  if(typeof m.content==='string'){
   if(!m.content||!wellFormed(m.content))throw new ModelServiceError('protocol');
   textBytes+=Buffer.byteLength(m.content);if(textBytes>(limits?.context.maxBytes??MAX_TEXT_INPUT))throw new ModelServiceError('limit');
   return Object.freeze({role:m.role,content:m.content});
  }
  if(!Array.isArray(m.content)||m.content.length===0||m.content.length>MAX_PARTS_PER_MESSAGE)throw new ModelServiceError('protocol');
  let messageImages=0;
  const parts=m.content.map((part:unknown)=>{
   if(exactDataRecord(part,['type','text'])&&part.type==='text'){
    if(typeof part.text!=='string'||!part.text||!wellFormed(part.text))throw new ModelServiceError('protocol');
    textBytes+=Buffer.byteLength(part.text);if(textBytes>(limits?.context.maxBytes??MAX_TEXT_INPUT))throw new ModelServiceError('limit');
    return Object.freeze({type:'text' as const,text:part.text});
   }
   if(exactDataRecord(part,['type','mimeType','data'])&&part.type==='image'){
    if(m.role!=='user')throw new ModelServiceError('protocol');
    if(!supportsImages)throw new ModelServiceError('capability');
    if(!(part.data instanceof Uint8Array))throw new ModelServiceError('protocol');
    if(part.data.byteLength===0||part.data.byteLength>MAX_IMAGE_BYTES)throw new ModelServiceError('limit');
    if(!imageSignature(part.mimeType,part.data))throw new ModelServiceError('protocol');
    if(++messageImages>MAX_IMAGES_PER_MESSAGE||++imageCount>MAX_IMAGES)throw new ModelServiceError('limit');
    imageBytes+=part.data.byteLength;if(imageBytes>MAX_TOTAL_IMAGE_BYTES)throw new ModelServiceError('limit');
    return Object.freeze({type:'image' as const,mimeType:part.mimeType,data:Uint8Array.from(part.data)});
   }
   throw new ModelServiceError('protocol');
  });
  return Object.freeze({role:m.role,content:Object.freeze(parts)});
 });
 if(limits){const last=normalized.at(-1);if(last?.role==='user'){const text=typeof last.content==='string'?last.content:last.content.filter(p=>p.type==='text').map(p=>p.text).join('');if(!draftFitsAiInput(text,limits))throw new ModelServiceError('limit');}}
 return Object.freeze(normalized);
}
function abortable<T>(promise:Promise<T>,signal:AbortSignal):Promise<T>{
 return new Promise((resolve,reject)=>{
  if(signal.aborted){void promise.catch(()=>{});reject(new ModelServiceError('cancelled'));return;}
  const abort=()=>{cleanup();reject(new ModelServiceError('cancelled'));};
  const cleanup=()=>signal.removeEventListener('abort',abort);
  signal.addEventListener('abort',abort,{once:true});
  promise.then(v=>{cleanup();resolve(v);},e=>{cleanup();reject(e);});
 });
}
export function createModelService(deps:ModelServiceDeps){
 const profiles=new Map<string,ModelProfile>();
 const adapters=new Map(deps.adapters);
 for(const p of deps.profiles){
  if(!id(p.id)||!id(p.adapterId)||!id(p.credentialId)||typeof p.model!=='string'||!p.model||p.model.length>256||
     typeof p.label!=='string'||!p.label||p.label.length>128||(p.supportsImages!==undefined&&typeof p.supportsImages!=='boolean')||
     profiles.has(p.id)||!adapters.has(p.adapterId))throw new ModelServiceError('configuration');
  profiles.set(p.id,Object.freeze({...p,supportsImages:p.supportsImages===true}));
 }
 const timeout=deps.timeoutMs??AI_MODEL_DEFAULT_TIMEOUT_MS;
 if(!Number.isSafeInteger(timeout)||timeout<1||timeout>AI_MODEL_HARD_TIMEOUT_MS||deps.requestParameters&&deps.runConfiguration)throw new ModelServiceError('configuration');
 const active=new Map<string,{actorId:string;controller:AbortController}>();
 const allowed=(a:string,p:string)=>{try{return id(a)&&deps.allow(a,p)===true;}catch{return false;}};
 return Object.freeze({
  list(actorId:string){return [...profiles.values()].filter(p=>allowed(actorId,p.id)).map(p=>Object.freeze({id:p.id,label:p.label,model:p.model,...(p.supportsImages?{supportsImages:true}:{})}));},
  cancel(actorId:string,runId:string){const r=active.get(runId);if(!r||r.actorId!==actorId)return false;r.controller.abort();return true;},
  async run(actorId:string,profileId:string,messages:readonly ModelMessage[],emit:(event:ModelEvent)=>void,signal?:AbortSignal,permit?:()=>boolean,prepared?:ModelRunConfiguration){
   const runId=randomUUID();let sequence=0,output='',timedOut=false,registered=false;
   let metricStart:{tick:number;utc:string}|null=null,firstVisibleTick:number|null=null;
   let usage:ProviderUsage|null=null,usageReported=false,usageInvalid=false,usageOpen=false;
   const controller=new AbortController();
   let timer:ReturnType<typeof setTimeout>|undefined;
   let iterator:AsyncIterator<string>|undefined;
   const clock=deps.clock??{now:()=>performance.now(),utc:()=>new Date().toISOString()};
   const sample=()=>{try{const tick=clock.now(),utc=clock.utc();return Number.isFinite(tick)&&tick>=0&&typeof utc==='string'&&Number.isFinite(Date.parse(utc))&&new Date(utc).toISOString()===utc?{tick,utc}:null;}catch{return null;}};
   const finishMetrics=(successful:boolean):RunMetrics|undefined=>{
    if(!metricStart)return undefined;const end=sample();if(!end||end.tick<metricStart.tick)return undefined;
    const elapsedMs=Math.floor(end.tick-metricStart.tick);
    const first=firstVisibleTick!==null&&firstVisibleTick>=metricStart.tick&&firstVisibleTick<=end.tick?Math.floor(firstVisibleTick-metricStart.tick):null;
    return Object.freeze({version:1,startedAt:metricStart.utc,endedAt:end.utc,elapsedMs,firstVisibleMs:first,usage:successful&&!usageInvalid?usage:null});
   };
   const forward=()=>controller.abort();
   const event=(value:Omit<Extract<ModelEvent,{type:'started'}>,'version'|'runId'|'sequence'>|
    Omit<Extract<ModelEvent,{type:'delta'}>,'version'|'runId'|'sequence'>|
    Omit<Extract<ModelEvent,{type:'completed'}>,'version'|'runId'|'sequence'>|
    Omit<Extract<ModelEvent,{type:'failed'}>,'version'|'runId'|'sequence'>|
    Omit<Extract<ModelEvent,{type:'cancelled'}>,'version'|'runId'|'sequence'>)=>{
    emit(Object.freeze({version:1,runId,sequence:++sequence,...value}) as ModelEvent);
   };
   const admitted=()=>{try{return allowed(actorId,profileId)&&(permit===undefined||permit()===true);}catch{return false;}};
   const check=()=>{if(controller.signal.aborted)throw new ModelServiceError(timedOut?'timeout':'cancelled');
    if(!admitted())throw new ModelServiceError('permission');};
   try{
    if(!admitted())throw new ModelServiceError('permission');
    const profile=profiles.get(profileId);
    if(!profile)throw new ModelServiceError('configuration');
    if(active.size>=MAX_RUNS)throw new ModelServiceError('limit');
    let parameters:ModelRequestParameters|undefined,runTimeout=timeout,inputLimits:AiInputLimits|undefined;
    try{
     if(deps.runConfiguration){const c=prepared??deps.runConfiguration(profile.id);parameters=modelRequestParameters(c.parameters);runTimeout=effectiveModelTimeout(c.timeoutMs,timeout);if(c.inputLimits!==undefined)inputLimits=parseAiInputLimits(c.inputLimits);}
     else if(prepared)throw Error('unexpected prepared configuration');
     else if(deps.requestParameters)parameters=modelRequestParameters(deps.requestParameters(profile.id));
    }catch{throw new ModelServiceError('configuration');}
    const normalized=normalize(messages,profile.supportsImages===true,inputLimits);
    check();
    if(signal?.aborted)controller.abort();
    signal?.addEventListener('abort',forward,{once:true});
    active.set(runId,{actorId,controller});registered=true;
    timer=setTimeout(()=>{timedOut=true;controller.abort();},runTimeout);
    event({type:'started'});check();
    const secret=await abortable(Promise.resolve().then(()=>deps.credential(profile.credentialId)),controller.signal);
    check();
    if(typeof secret!=='string'||!secret||secret.length>8192||/[\r\n\0]/.test(secret))throw new ModelServiceError('configuration');
    const reportUsage=(value:ProviderUsage)=>{
     if(!usageOpen||controller.signal.aborted)return;
     if(usageReported){usageInvalid=true;usage=null;return;}
     usageReported=true;const parsed=parseNormalizedProviderUsage(value);
     if(parsed)usage=parsed;else{usageInvalid=true;usage=null;}
    };
    iterator=adapters.get(profile.adapterId)!.stream({model:profile.model,messages:normalized,credential:secret,signal:controller.signal,...(parameters?{parameters}:{}),reportUsage})[Symbol.asyncIterator]();
    metricStart=sample();usageOpen=true;
    while(true){
     check();
     const item=await abortable(Promise.resolve(iterator.next()),controller.signal);
     check();
     if(item.done){usageOpen=false;break;}
     if(typeof item.value!=='string'||!wellFormed(item.value))throw new ModelServiceError('protocol');
     if(!item.value)continue;
     if(Buffer.byteLength(output)+Buffer.byteLength(item.value)>MAX_OUTPUT)throw new ModelServiceError('limit');
     if(firstVisibleTick===null){try{const tick=clock.now();if(Number.isFinite(tick)&&metricStart&&tick>=metricStart.tick)firstVisibleTick=tick;}catch{/* timing is optional */}}
     output+=item.value;event({type:'delta',text:item.value});
    }
    check();
    event({type:'completed'});
    const metrics=finishMetrics(true);
    return Object.freeze({status:'completed' as const,runId,text:output,...(metrics?{metrics}:{})});
   }catch(e){
    const code:ModelFailure=timedOut?'timeout':controller.signal.aborted?'cancelled':e instanceof ModelServiceError?e.code:'provider';
    usageOpen=false;
    try{event(code==='cancelled'?{type:'cancelled'}:{type:'failed',code});}catch{/* no retry on disconnected consumer */}
    const metrics=finishMetrics(false);
    return Object.freeze({status:code==='cancelled'?'cancelled' as const:'failed' as const,runId,code,...(metrics?{metrics}:{})});
   }finally{
    if(timer!==undefined)clearTimeout(timer);
    controller.abort();
    signal?.removeEventListener('abort',forward);
    if(registered)active.delete(runId);
    if(iterator?.return){try{void Promise.resolve(iterator.return()).catch(()=>{});}catch{/* best effort transport cleanup */}}
   }
  }
 });
}
