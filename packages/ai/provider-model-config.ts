/** Host-only V2 snapshot. No project, renderer, HTTP or persistent catalog authority.
 * Only construct from trusted approved metadata. Activation/transactional replacement is separate.
 */
import {createHash} from 'node:crypto';
import {parseAiProviderCatalogV2,type AiProviderV2} from '../contracts/ai-provider-catalog.ts';
import {normalizeAiEndpoint} from '../contracts/ai-model-catalog.ts';
import type {CredentialVault} from './global-model-config.ts';
import {defaultAiAdapterVisual,parseAiAdapterVisual,type AiModelVisual} from '../contracts/ai-adapter-visual.ts';
import type {ResolvedAdapterVisual} from './adapters/visual-registry.ts';
import type {ChatAdapterResolver} from './adapters/registry.ts';
import {resolveModelParameterCandidate,type AdapterParameterResolver,type ModelParameterCandidate} from './adapters/parameter-registry.ts';
import type {AiApprovedParameterView} from '../contracts/ai-approved-parameter-view.ts';
import {resolveLocalModelLimits,modelInputLimits} from '../contracts/ai-local-model-limits.ts';
import type {AiModelParameterOverrides} from '../contracts/ai-model-parameters.ts';
import {createChatCompletionsAdapter} from './chat-completions-adapter.ts';
import {createModelService,ModelServiceError,type ModelRunConfiguration,type ModelProfile,type ModelAdapter,type ModelMessage,type ModelEvent} from './model-service.ts';
export interface ProviderModelDeps {
 readonly catalog:unknown;
 /** Stable trusted store identity; never supplied by a request. */
 readonly storeScope:string;
 readonly vault:CredentialVault;
 readonly canManageProvider:(actorId:string,providerId:string)=>boolean;
 readonly canUseModel:(actorId:string,modelId:string)=>boolean;
 /** Native approval/transaction layer must independently authorize any credential mutation. */
 readonly canMutateCredential:(actorId:string,providerId:string,operation:'set'|'clear')=>boolean;
 readonly fetcher?:typeof fetch;
 readonly adapterResolver?:ChatAdapterResolver;
 readonly visualResolver?:(endpoint:URL,model:string)=>ResolvedAdapterVisual;
 readonly parameterResolver?:AdapterParameterResolver;
 readonly timeoutMs?:number;
}
const validId=(s:unknown):s is string=>typeof s==='string'&&/^[a-zA-Z0-9._-]{1,128}$/.test(s);
/** Bound to store + stable provider identity + exact canonical destination/protocol.
 * Labels and models do not affect the shared credential identity.
 */
export function providerCredentialTarget(storeScope:string,provider:AiProviderV2):string{
 if(typeof storeScope!=='string'||!storeScope||storeScope.length>4096)throw new ModelServiceError('configuration');
 const p=parseAiProviderCatalogV2({version:2,providers:[provider]}).providers[0];
 return createHash('sha256').update(JSON.stringify(['weavespace-ai-provider-v2',storeScope,p.id,p.protocol,normalizeAiEndpoint(p.baseUrl,'base')])).digest('hex');
}
export function createProviderModelConfig(deps:ProviderModelDeps){
 const catalog=parseAiProviderCatalogV2(deps.catalog);
 if(typeof deps.storeScope!=='string'||!deps.storeScope||deps.storeScope.length>4096)throw new ModelServiceError('configuration');
 const targets=new Map<string,string>(),adapters=new Map<string,ModelAdapter>(),owners=new Map<string,string>();
 const profiles:ModelProfile[]=[];
 const visualEndpoints=new Map<string,string>();
 const userParameters=new Map<string,{provider?:AiModelParameterOverrides;model?:AiModelParameterOverrides}>();
 for(const p of catalog.providers){
  const target=providerCredentialTarget(deps.storeScope,p);
  targets.set(p.id,target);
  if(!p.enabled)continue;
  adapters.set(p.id,createChatCompletionsAdapter(normalizeAiEndpoint(p.baseUrl,'base'),deps.fetcher,deps.adapterResolver));
  for(const m of p.models){
   if(!m.enabled)continue;
   owners.set(m.id,p.id);
   visualEndpoints.set(m.id,normalizeAiEndpoint(p.baseUrl,'base'));
   userParameters.set(m.id,{provider:p.parameterDefaults,model:m.parameters});
   profiles.push({id:m.id,label:m.displayName,model:m.modelId,adapterId:p.id,credentialId:target,supportsImages:m.supportsImages});
  }
 }
 const safe=(fn:()=>boolean)=>{try{return fn()===true;}catch{return false;}};
 const manage=(a:string,p:string)=>validId(a)&&targets.has(p)&&safe(()=>deps.canManageProvider(a,p));
 const use=(a:string,m:string)=>validId(a)&&owners.has(m)&&safe(()=>deps.canUseModel(a,m));
 const mutate=(a:string,p:string,op:'set'|'clear')=>manage(a,p)&&safe(()=>deps.canMutateCredential(a,p,op));
 // One resolver for configuration previews and actual admitted runs.
 const parameterCandidate=(id:string,wire:string):ModelParameterCandidate=>{
  const own=userParameters.get(id),endpoint=visualEndpoints.get(id);
  if(!own||!endpoint)throw new ModelServiceError('configuration');
  let suggestion:ReturnType<AdapterParameterResolver>={};
  try{if(deps.parameterResolver)suggestion=deps.parameterResolver(new URL(endpoint),wire);}
  catch{suggestion={diagnostic:'invalid'};}
  return resolveModelParameterCandidate(own.provider,own.model,suggestion);
 };
 const wireModels=new Map(profiles.map(p=>[p.id,p.model]));
 const runConfiguration=(id:string):ModelRunConfiguration=>{
  const wire=wireModels.get(id);if(!wire)throw new ModelServiceError('configuration');
  const values=parameterCandidate(id,wire).values;
  const {maxOutputTokens,temperature,topP,timeoutMs}=values;
  return Object.freeze({parameters:Object.freeze({maxOutputTokens,temperature,topP}),timeoutMs,inputLimits:modelInputLimits(resolveLocalModelLimits(values,deps.timeoutMs))});
 };
 const service=createModelService({profiles,adapters,credential:async target=>deps.vault.read(target),allow:use,timeoutMs:deps.timeoutMs,runConfiguration});
 const revisions=new Map<string,number>();
 const bump=(p:string)=>revisions.set(p,(revisions.get(p)??0)+1);
 return Object.freeze({
  catalogFor(actor:string){return Object.freeze({version:2 as const,providers:Object.freeze(catalog.providers.filter(p=>manage(actor,p.id)))});},
  list:(actor:string)=>service.list(actor),
  listWithLimits(actor:string){return Object.freeze(service.list(actor).filter(p=>use(actor,p.id)).map(p=>Object.freeze({...p,inputLimits:runConfiguration(p.id).inputLimits!})).filter(p=>use(actor,p.id)));},
  /** Bind a single trusted snapshot to the admitted conversation before history selection. */
  prepareRun(actor:string,id:string){
   if(!use(actor,id))return null;
   const c=runConfiguration(id);
   if(!use(actor,id))return null;
   return Object.freeze({inputLimits:c.inputLimits!,run(messages:readonly ModelMessage[],emit:(event:ModelEvent)=>void,signal?:AbortSignal,permit?:()=>boolean){return service.run(actor,id,messages,emit,signal,permit,c);}});
  },
  // Host-only read projection. No request-supplied endpoints, credential access, writes or transport.
  // Resolve current activation on every read, even when the approved model service is cached.
  listParameterCandidates(actor:string):readonly (ModelParameterCandidate&{readonly profileId:string;readonly wireModel:string})[]{
   return Object.freeze(service.list(actor).filter(p=>use(actor,p.id)).map(p=>{
    return Object.freeze({profileId:p.id,wireModel:p.model,...parameterCandidate(p.id,p.model)});
   }).filter(p=>use(actor,p.profileId)));
  },
  listApprovedParameters(actor:string):readonly AiApprovedParameterView[]{
   return Object.freeze(service.list(actor).filter(p=>use(actor,p.id)).map(p=>{const c=parameterCandidate(p.id,p.model);return Object.freeze({profileId:p.id,wireModel:p.model,...c,timeoutMs:resolveLocalModelLimits(c.values,deps.timeoutMs).timeoutMs});}).filter(p=>use(actor,p.profileId)));
  },
  // Re-evaluate activation on every read, including a cached model service.
  // No credential read, transport call or renderer-supplied endpoint.
  listVisuals(actor:string):readonly AiModelVisual[]{
   return Object.freeze(service.list(actor).filter(p=>use(actor,p.id)).map(p=>{
    const base={profileId:p.id,wireModel:p.model};
    const fallback=()=>Object.freeze({...base,source:'default' as const,visual:defaultAiAdapterVisual()});
    try{
     const endpoint=visualEndpoints.get(p.id);
     if(!endpoint||!deps.visualResolver)return fallback();
     const r=deps.visualResolver(new URL(endpoint),p.model);
     const visual=parseAiAdapterVisual(r.visual);
     if(!visual||!['plugin','builtin','default'].includes(r.source))return fallback();
     return Object.freeze({...base,source:r.source,visual,...(r.diagnostic==='conflict'||r.diagnostic==='invalid'?{diagnostic:r.diagnostic}:{})});
    }catch{return fallback();}
   }).filter(p=>use(actor,p.profileId)));
  },
  credentialStatus(actor:string,p:string){
   if(!manage(actor,p))return {status:'denied'} as const;
   try{return {status:'ready',configured:deps.vault.read(targets.get(p)!)!==null} as const;}
   catch{return {status:'unavailable'} as const;}
  },
  setCredential(actor:string,p:string,secret:string){
   if(!mutate(actor,p,'set'))return {status:'denied'} as const;
   if(typeof secret!=='string'||!/^[\x21-\x7e]{1,2560}$/.test(secret))return {status:'invalid'} as const;
   bump(p);
   try{
    const target=targets.get(p)!;
    if(!deps.vault.write(target,secret)||deps.vault.read(target)!==secret)return {status:'unavailable'} as const;
    return {status:'ready'} as const;
   }catch{return {status:'unavailable'} as const;}
  },
  clearCredential(actor:string,p:string){
   if(!mutate(actor,p,'clear'))return {status:'denied'} as const;
   bump(p);
   try{
    const target=targets.get(p)!;
    if(!deps.vault.remove(target)||deps.vault.read(target)!==null)return {status:'unavailable'} as const;
    return {status:'ready'} as const;
   }catch{return {status:'unavailable'} as const;}
  },
  cancel:(actor:string,runId:string)=>service.cancel(actor,runId),
  run(actor:string,m:string,messages:readonly ModelMessage[],emit:(event:ModelEvent)=>void,signal?:AbortSignal,permit?:()=>boolean){
   return service.run(actor,m,messages,emit,signal,permit);
  },
  async testConnection(actor:string,m:string,signal?:AbortSignal){
   const p=owners.get(m);
   if(!p||!manage(actor,p)||!use(actor,m))return {status:'denied'} as const;
   const before=revisions.get(p)??0;
   const permit=()=>manage(actor,p)&&before===(revisions.get(p)??0);
   const result=await service.run(actor,m,[{role:'user',content:'Reply with OK.'}],()=>{},signal,permit);
   if(!permit()||!use(actor,m))return {status:'unavailable'} as const;
   return result.status==='completed'?{status:'ready' as const}:{status:result.status,code:result.code};
  },
 });
}
