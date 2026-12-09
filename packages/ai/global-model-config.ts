/** Host-only global model configuration. No file/project/renderer access.
 * Profile catalog comes from trusted startup configuration, not chat requests.
 * A changed endpoint or model profile ID gets a different vault target.
 */
import {createHash} from 'node:crypto';
import {createModelService,ModelServiceError,type ModelAdapter,type ModelProfile,type ModelMessage,type ModelEvent} from './model-service.ts';
import {createChatCompletionsAdapter} from './chat-completions-adapter.ts';
export interface CredentialVault {
 read(target:string):string|null;
 write(target:string,secret:string):boolean;
 remove(target:string):boolean;
}
export interface GlobalModelDeps {
 readonly catalog:unknown;
 readonly vault:CredentialVault;
 readonly canUse:(actorId:string,profileId:string)=>boolean;
 readonly canManage:(actorId:string,profileId:string)=>boolean;
 readonly fetcher?:typeof fetch;
 readonly timeoutMs?:number;
}
export interface ModelCatalogProfile {readonly id:string;readonly label:string;readonly model:string;readonly endpoint:string}
const invalid=()=>new ModelServiceError('configuration');
export function validateModelCatalog(raw:unknown):readonly ModelCatalogProfile[]{
 if(!Array.isArray(raw)||raw.length>32)throw invalid();
 const seen=new Set<string>();
 return Object.freeze(raw.map(v=>{
  if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).length!==4||
    !['id','label','model','endpoint'].every(k=>Object.hasOwn(v,k)))throw invalid();
  const p=v as ModelCatalogProfile;
  if(typeof p.id!=='string'||!/^[a-zA-Z0-9._-]{1,128}$/.test(p.id)||seen.has(p.id)||
    typeof p.label!=='string'||!p.label||p.label.length>128||
    typeof p.model!=='string'||!p.model||p.model.length>256||
    typeof p.endpoint!=='string'||p.endpoint.length>2048)throw invalid();
  let u:URL;try{u=new URL(p.endpoint);}catch{throw invalid();}
  if(u.protocol!=='https:'||u.username||u.password||u.hash||u.search||!u.pathname.endsWith('/chat/completions'))throw invalid();
  seen.add(p.id);return Object.freeze({id:p.id,label:p.label,model:p.model,endpoint:u.href});
 }));
}
export function createGlobalModelConfig(deps:GlobalModelDeps){
 const catalog=validateModelCatalog(deps.catalog);
 const targets=new Map<string,string>(),adapters=new Map<string,ModelAdapter>(),profiles:ModelProfile[]=[];
 for(const p of catalog){
  const target=createHash('sha256').update(JSON.stringify(['weavespace-ai-v1',p.id,p.endpoint])).digest('hex');
  targets.set(p.id,target);
  adapters.set(p.id,createChatCompletionsAdapter(p.endpoint,deps.fetcher));
  profiles.push({id:p.id,label:p.label,model:p.model,adapterId:p.id,credentialId:target});
 }
 const generation=new Map<string,number>();
 const authorized=(fn:GlobalModelDeps['canUse'],a:string,p:string)=>{
  try{return targets.has(p)&&fn(a,p)===true;}catch{return false;}
 };
 const use=(a:string,p:string)=>authorized(deps.canUse,a,p);
 const manage=(a:string,p:string)=>authorized(deps.canManage,a,p);
 // Separate service instance per configuration, not per request; retains
 // global run cap. Secret is resolved only when an authorized run starts.
 const service=createModelService({profiles,adapters,credential:async id=>deps.vault.read(id),allow:use,timeoutMs:deps.timeoutMs});
 function set(actor:string,p:string,secret:string){
  if(!manage(actor,p))return {status:'denied'} as const;
  if(typeof secret!=='string'||!/^[\x21-\x7e]{1,2560}$/.test(secret))return {status:'invalid'} as const;
  try{
   if(!deps.vault.write(targets.get(p)!,secret))return {status:'unavailable'} as const;
   generation.set(p,(generation.get(p)??0)+1);return {status:'ready'} as const;
  }catch{return {status:'unavailable'} as const;}
 }
 return Object.freeze({
  list:(actor:string)=>service.list(actor),
  credentialStatus(actor:string,p:string){
   if(!manage(actor,p))return {status:'denied'} as const;
   try{return {status:'ready' as const,configured:deps.vault.read(targets.get(p)!)!==null};}
   catch{return {status:'unavailable'} as const;}
  },
  setCredential:set,
  clearCredential(actor:string,p:string){
   if(!manage(actor,p))return {status:'denied'} as const;
   try{
    if(!deps.vault.remove(targets.get(p)!))return {status:'unavailable'} as const;
    generation.set(p,(generation.get(p)??0)+1);return {status:'ready'} as const;
   }catch{return {status:'unavailable'} as const;}
  },
  cancel:(actor:string,runId:string)=>service.cancel(actor,runId),
  run(actor:string,p:string,messages:readonly ModelMessage[],emit:(event:ModelEvent)=>void,signal?:AbortSignal,permit?:()=>boolean){
   return service.run(actor,p,messages,emit,signal,permit);
  },
  async testConnection(actor:string,p:string,signal?:AbortSignal){
   if(!manage(actor,p)||!use(actor,p))return {status:'denied'} as const;
   const start=generation.get(p)??0;
   const r=await service.run(actor,p,[{role:'user',content:'Reply with OK.'}],()=>{},signal);
   if(start!==(generation.get(p)??0))return {status:'unavailable'} as const;
   return r.status==='completed'?{status:'ready' as const}:{status:r.status,code:r.code};
  },
 });
}
