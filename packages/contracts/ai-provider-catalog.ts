/** V2 pure metadata contract. No credentials, IO, network, or project authority. */
import {normalizeAiEndpoint,parseAiCatalog} from './ai-model-catalog.ts';
import {parseAiModelParameterOverrides,resolveAiModelParameters,type AiModelParameterOverrides} from './ai-model-parameters.ts';

export type AiProviderProtocol = 'openai-chat-completions';
export interface AiModelV2 {
 readonly id:string;
 readonly modelId:string;
 readonly displayName:string;
 readonly enabled:boolean;
 /** User-declared model capability; false by default for legacy catalogs. */
 readonly supportsImages:boolean;
 /** Explicit user overrides only. Absent means inherit; plugin suggestions are not persisted here. */
 readonly parameters?:AiModelParameterOverrides;
}
export interface AiProviderV2 {
 readonly id:string;
 readonly name:string;
 readonly protocol:AiProviderProtocol;
 readonly baseUrl:string;
 readonly enabled:boolean;
 readonly models:readonly AiModelV2[];
 /** User defaults inherited by models; absent preserves the legacy V2 byte shape. */
 readonly parameterDefaults?:AiModelParameterOverrides;
}
export interface AiProviderCatalogV2 {
 readonly version:2;
 readonly providers:readonly AiProviderV2[];
}
const invalid=()=>Error('Invalid AI provider catalog');
function record(v:unknown,keys:readonly string[],optional:readonly string[]=[]):Record<string,unknown>{
 if(!v||typeof v!=='object'||Array.isArray(v)||!keys.every(k=>Object.hasOwn(v,k)))throw invalid();
 const proto=Object.getPrototypeOf(v);if(proto!==Object.prototype&&proto!==null)throw invalid();
 for(const k of Reflect.ownKeys(v)){
  if(typeof k!=='string'||(!keys.includes(k)&&!optional.includes(k)))throw invalid();
  const d=Object.getOwnPropertyDescriptor(v,k);if(!d||!d.enumerable||!Object.hasOwn(d,'value'))throw invalid();
 }
 return v as Record<string,unknown>;
}
function parameters(raw:Record<string,unknown>,key:string):AiModelParameterOverrides|undefined{
 if(!Object.hasOwn(raw,key))return undefined;
 if(raw[key]===undefined)throw invalid();
 const p=parseAiModelParameterOverrides(raw[key]);
 return Object.keys(p).length? p:undefined;
}
function id(v:unknown):string{
 if(typeof v!=='string'||!/^[a-zA-Z0-9._-]{1,128}$/.test(v))throw invalid();
 return v;
}
function label(v:unknown,max:number):string{
 if(typeof v!=='string'||!v.trim()||v.length>max||/[\u0000-\u001f\u007f]/.test(v))throw invalid();
 return v;
}
function flag(v:unknown):boolean{
 if(typeof v!=='boolean')throw invalid();
 return v;
}
/** Canonical base URL, preserving the original canonical Chat Completions target. */
export function canonicalAiBaseUrl(raw:unknown):string{
 if(typeof raw!=='string')throw invalid();
 const endpoint=normalizeAiEndpoint(raw,'base');
 const base=endpoint.slice(0,-'/chat/completions'.length);
 if(normalizeAiEndpoint(base,'base')!==endpoint)throw invalid();
 return base;
}
export function parseAiProviderCatalogV2(raw:unknown):AiProviderCatalogV2{
 const root=record(raw,['version','providers']);
 if(root.version!==2||!Array.isArray(root.providers)||root.providers.length>32)throw invalid();
 const providerIds=new Set<string>(),modelIds=new Set<string>();
 let modelCount=0;
 const providers=root.providers.map(value=>{
  const p=record(value,['id','name','protocol','baseUrl','enabled','models'],['parameterDefaults']);
  const parameterDefaults=parameters(p,'parameterDefaults');
  resolveAiModelParameters({userProvider:parameterDefaults});
  const providerId=id(p.id);
  if(providerIds.has(providerId)||p.protocol!=='openai-chat-completions'||!Array.isArray(p.models))throw invalid();
  providerIds.add(providerId);
  const wireIds=new Set<string>();
  const models=p.models.map(value=>{
   const m=record(value,['id','modelId','displayName','enabled'],['supportsImages','parameters']);
   const overrides=parameters(m,'parameters');
   resolveAiModelParameters({userProvider:parameterDefaults,userModel:overrides});
   const stableId=id(m.id),modelId=label(m.modelId,256);
   if(modelIds.has(stableId)||wireIds.has(modelId)||++modelCount>32)throw invalid();
   modelIds.add(stableId);wireIds.add(modelId);
   return Object.freeze({id:stableId,modelId,displayName:label(m.displayName,128),enabled:flag(m.enabled),
    supportsImages:Object.hasOwn(m,'supportsImages')?flag(m.supportsImages):false,...(overrides?{parameters:overrides}:{})});
  });
  return Object.freeze({id:providerId,name:label(p.name,128),protocol:'openai-chat-completions' as const,
   baseUrl:canonicalAiBaseUrl(p.baseUrl),enabled:flag(p.enabled),models:Object.freeze(models),...(parameterDefaults?{parameterDefaults}:{})});
 });
 return Object.freeze({version:2,providers:Object.freeze(providers)});
}
/** Pure migration candidate only. Caller MUST authenticate the old catalog and handle vault/receipts.
 * Never infer that identical URLs mean identical accounts; preserve every legacy stable model ID.
 */
export function planLegacyAiProviderCatalog(raw:unknown):AiProviderCatalogV2{
 return parseAiProviderCatalogV2({version:2,providers:parseAiCatalog(raw).map(p=>{
  const base=canonicalAiBaseUrl(p.endpoint);
  if(normalizeAiEndpoint(base,'base')!==p.endpoint)throw invalid();
  return {
  id:p.id,name:p.label,protocol:'openai-chat-completions',baseUrl:base,enabled:true,
  models:[{id:p.id,modelId:p.model,displayName:p.label,enabled:true}]
 }})});
}
