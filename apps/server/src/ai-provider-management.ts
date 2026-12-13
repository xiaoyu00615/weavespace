/** Trusted V2 configuration coordinator. Only Host composes it under managed-store lock. */
import {createHash} from 'node:crypto';
import {observeDiagnostic,observeDiagnosticOperation,diagnosticResult,type Logger} from '../../../packages/observability/index.ts';
import {parseAiProviderCatalogV2,planLegacyAiProviderCatalog,type AiProviderCatalogV2} from '../../../packages/contracts/ai-provider-catalog.ts';
import {normalizeAiEndpoint,parseAiCatalog} from '../../../packages/contracts/ai-model-catalog.ts';
import type {AiProviderKeyEdit,AiProviderSettingsState,AiProviderSettingsSaveResult,AiProviderOperationPhase,AiProviderApprovalMode,AiApprovalModeResult} from '../../../packages/contracts/ai-provider-settings.ts';
import {createProviderModelConfig,providerCredentialTarget} from '../../../packages/ai/provider-model-config.ts';
import type {createAdapterPluginHost} from './ai-adapter-plugins.ts';
import type {GlobalModelDeps} from '../../../packages/ai/global-model-config.ts';
import {createProviderProbe,type ProbeApprovalDetails} from './ai-provider-probe.ts';
import type {createApprovedProviderStore} from './ai-approved-provider-store.ts';
import type {ApprovedCatalogStore} from './ai-approved-catalog.ts';
import type {ProviderApprovalOutcome} from './ai-provider-native-approval.ts';
const digest=(s:string)=>createHash('sha256').update(s).digest('hex');
type Store=ReturnType<typeof createApprovedProviderStore>;
type Snapshot=NonNullable<ReturnType<Store['snapshot']>>;
export type ProviderSaveApproval={readonly catalog:AiProviderCatalogV2;readonly credentialOperations:readonly {providerId:string;operation:'set'|'clear'}[];readonly migrateLegacy:boolean};
export interface ProviderManagementDeps{
 readonly store:Store;
 readonly legacy:ApprovedCatalogStore;
 readonly models:GlobalModelDeps;
 readonly storeScope:string;
 readonly actorId:string;
 readonly authorize:()=>boolean;
 readonly adapterPlugins?:ReturnType<typeof createAdapterPluginHost>;
 readonly diagnosticLogger?:Logger;
 readonly approvalMode?:AiProviderApprovalMode;
 readonly modePreference?:{read():AiProviderApprovalMode;save(mode:AiProviderApprovalMode):boolean};
 readonly approveMode?:(remember:boolean,signal:AbortSignal)=>Promise<ProviderApprovalOutcome>;
 readonly approveSave:(details:ProviderSaveApproval,signal:AbortSignal)=>Promise<ProviderApprovalOutcome>;
 readonly approveProbe:(details:ProbeApprovalDetails,signal:AbortSignal)=>Promise<ProviderApprovalOutcome>;
}
const validSecret=(s:unknown):s is string=>typeof s==='string'&&/^[\x21-\x7e]{1,2560}$/.test(s);
const allowed=(fn:()=>boolean)=>{try{return fn()===true;}catch{return false;}};
export function createProviderManagement(d:ProviderManagementDeps){
 let approvalMode=d.approvalMode??'strict';
 if(approvalMode!=='strict'&&approvalMode!=='personal')throw Error('invalid approval mode');
 const initial=parseAiCatalog(d.models.catalog);
 let busy=false,probing=false;
 const modeEditable=!!d.modePreference&&!!d.approveMode;
 const remembered=()=>approvalMode==='personal'&&d.modePreference?.read()==='personal';
 // Legacy data is projected only from an authenticated receipt. No migration by URL grouping.
 function snapshot():Snapshot|null{
  const v2=d.store.snapshot();if(v2)return v2;
  const state=d.legacy.inspect();
  if(state.state==='unavailable')throw Error('legacy unavailable');
  if(state.state==='absent'){if(initial.length)throw Error('legacy unverified');return null;}
  const old=parseAiCatalog(d.legacy.load(null)),catalog=planLegacyAiProviderCatalog(old);
  const targets=new Map<string,string>();
  for(const p of catalog.providers){
   const prior=old.find(x=>x.id===p.id)!;
   targets.set(providerCredentialTarget(d.storeScope,p),digest(JSON.stringify(['weavespace-ai-v1',prior.id,prior.endpoint])));
  }
  return Object.freeze({catalog,revision:'legacy:'+digest(JSON.stringify(old)),storeScope:d.storeScope,vault:Object.freeze({
   read(base:string){const t=targets.get(base);if(!t)return null;const value=d.models.vault.read(t);if(value!==null&&!validSecret(value))throw Error('credential unavailable');return value;},
   write(){return false;},remove(){return false;}
  })});
 }
 function state():AiProviderSettingsState{
  const s=snapshot(),catalog=s?.catalog??{version:2 as const,providers:[]};
  const approvedParameters=allowed(d.authorize)?models()?.listApprovedParameters(d.actorId)??[]:[];
  return {catalog,approvedParameters,...(d.approvalMode?{approvalMode}:{}),...(modeEditable?{approvalMode,approvalModeEditable:true,approvalModeRemembered:remembered()}:{}),revision:s?.revision??null,configuredProviderIds:s?catalog.providers.filter(p=>s.vault.read(providerCredentialTarget(s.storeScope,p))!==null).map(p=>p.id):[],canSave:true};
 }
 const authorize=(permit:()=>boolean)=>allowed(d.authorize)&&allowed(permit);
 let cached:{revision:string;models:ReturnType<typeof createProviderModelConfig>}|null=null;
 function models(){
  const s=snapshot();if(!s)return null;
  if(cached?.revision===s.revision)return cached.models;
  const service=createProviderModelConfig({catalog:s.catalog,storeScope:s.storeScope,vault:s.vault,
   canManageProvider:actor=>actor===d.actorId&&allowed(d.authorize),canMutateCredential:()=>false,
   canUseModel:(actor,id)=>actor===d.actorId&&allowed(d.authorize)&&d.models.canUse(actor,id),
   fetcher:d.models.fetcher,timeoutMs:d.models.timeoutMs,adapterResolver:d.adapterPlugins?.resolve,visualResolver:d.adapterPlugins?.resolveVisual,parameterResolver:d.adapterPlugins?.resolveParameters});
  cached={revision:s.revision,models:service};return service;
 }
 async function save(raw:unknown,rawEdits:unknown,expected:unknown,permit:()=>boolean,signal:AbortSignal,onPhase?:(phase:AiProviderOperationPhase)=>void):Promise<AiProviderSettingsSaveResult>{
  if(!authorize(permit)||signal.aborted)return {status:'denied'};
  if(busy||probing)return {status:'conflict'};
  let catalog:AiProviderCatalogV2;const edits:AiProviderKeyEdit[]=[];
  try{
   catalog=parseAiProviderCatalogV2(raw);
   if(!(expected===null||typeof expected==='string'&&expected.length<=256)||!Array.isArray(rawEdits)||rawEdits.length>catalog.providers.length)return {status:'invalid'};
   const seen=new Set<string>();
   for(const e of rawEdits){
    if(!e||typeof e!=='object'||!catalog.providers.some(p=>p.id===e.providerId)||seen.has(e.providerId))return {status:'invalid'};
    seen.add(e.providerId);
    if(e.operation==='set'&&Object.keys(e).length===3&&validSecret(e.secret))edits.push({providerId:e.providerId,operation:'set',secret:e.secret});
    else if(e.operation==='clear'&&Object.keys(e).length===2)edits.push({providerId:e.providerId,operation:'clear'});
    else return {status:'invalid'};
   }
  }catch{return {status:'invalid'};}
  busy=true;
  try{
   const prior=snapshot();if((prior?.revision??null)!==expected)return {status:'conflict'};
   const migration=prior?.revision.startsWith('legacy:')===true;
   const details=Object.freeze({catalog,credentialOperations:Object.freeze(edits.map(e=>Object.freeze({providerId:e.providerId,operation:e.operation}))),migrateLegacy:migration});
   if(approvalMode==='strict'){
    onPhase?.('approval');
    const approval=await d.approveSave(details,signal);
    const approvalResult=approval===true?'APPROVED':approval===false?'CANCELLED':diagnosticResult(approval);
    observeDiagnostic(d.diagnosticLogger,{event:'CONFIG_APPROVAL',action:'provider-save',result:approvalResult,level:approval===true?'INFO':'WARN'});
    if(approval!==true)return {status:approval===false?'cancelled':approval};
   }
   const permitted=()=>authorize(permit)&&!signal.aborted;
   if(!permitted())return {status:'denied'};
   if((snapshot()?.revision??null)!==expected)return {status:'conflict'};
   // Only exact old destination/provider bindings are copied; never reuse across changed endpoints.
   if(migration&&prior){
    for(const p of catalog.providers){
     if(edits.some(e=>e.providerId===p.id))continue;
     const old=prior.catalog.providers.find(q=>q.id===p.id);
     if(!old||old.protocol!==p.protocol||normalizeAiEndpoint(old.baseUrl,'base')!==normalizeAiEndpoint(p.baseUrl,'base'))continue;
     const key=prior.vault.read(providerCredentialTarget(prior.storeScope,old));
     if(key!==null){if(!validSecret(key))return {status:'unavailable'};edits.push({providerId:p.id,operation:'set',secret:key});}
    }
   }
   onPhase?.('persisting');
   const result=d.store.save(catalog,edits,migration?null:expected as string|null,permitted);
   if(result.status!=='ready')return result;
   try{const confirmed=state();if(confirmed.revision!==result.revision)return {status:'unknown'};models();return {status:'ready',state:confirmed};}
   catch{return {status:'unknown'};}
  }catch{return {status:'unavailable'};}
  finally{busy=false;}
 }
 return Object.freeze({
  state,models,adapterPlugins:d.adapterPlugins,
  effectiveApprovalMode:()=>approvalMode,
  async changeApprovalMode(mode:unknown,remember:unknown,expected:unknown,permit:()=>boolean,signal:AbortSignal):Promise<AiApprovalModeResult>{
   return observeDiagnosticOperation(d.diagnosticLogger,'CONFIG_MODE_RESULT',{action:'approval-mode'},async():Promise<AiApprovalModeResult>=>{
   if(!authorize(permit)||signal.aborted||!modeEditable)return {status:'denied'};
   if((mode!=='personal'&&mode!=='strict')||typeof remember!=='boolean'||(expected!=='strict'&&expected!=='personal'))return {status:'invalid'};
   if(busy||probing)return {status:'busy'};
   if(expected!==approvalMode)return {status:'conflict'};
   busy=true;
   try{
    const preference=d.modePreference!;
    if(mode==='strict'){
     approvalMode='strict';
     if(!preference.save('strict'))return {status:'unavailable'};
     return {status:'ready',mode:approvalMode,remembered:false};
    }
    if(approvalMode!=='personal'||remember&&!remembered()){
     const approved=await d.approveMode!(remember,signal);
     observeDiagnostic(d.diagnosticLogger,{event:'CONFIG_APPROVAL',action:'approval-mode',result:approved===true?'APPROVED':approved===false?'CANCELLED':diagnosticResult(approved),level:approved===true?'INFO':'WARN'});
     if(approved!==true)return {status:approved===false?'cancelled':approved};
    }
    if(!authorize(permit)||signal.aborted)return {status:'denied'};
    if(!preference.save(remember?'personal':'strict')){approvalMode='strict';return {status:'unavailable'};}
    approvalMode='personal';
    return {status:'ready',mode:approvalMode,remembered:remembered()};
   }catch{return {status:'unavailable'};}
   finally{busy=false;}
   },value=>diagnosticResult(value.status));
  },
  selectionScope:()=>digest(JSON.stringify(['weavespace-ai-selection-v1',d.storeScope])),
  modelGroups(){const s=snapshot(),visible=new Set(models()?.list(d.actorId).map(m=>m.id)??[]);return (s?.catalog.providers??[]).filter(p=>p.enabled).map(p=>({id:p.id,name:p.name,modelIds:p.models.filter(m=>m.enabled&&visible.has(m.id)).map(m=>m.id)})).filter(p=>p.modelIds.length>0);},
  isProbing:()=>probing,
  save:(...args:Parameters<typeof save>)=>observeDiagnosticOperation(d.diagnosticLogger,'CONFIG_SAVE_RESULT',{action:'provider-save'},()=>save(...args),value=>diagnosticResult(value.status)),
  async probe(raw:unknown,permit:()=>boolean,signal:AbortSignal,onPhase?:(phase:AiProviderOperationPhase)=>void){
   if(!authorize(permit)||signal.aborted)return {status:'denied'} as const;
   if(busy||probing)return {status:'busy'} as const;
   probing=true;
   try{return await createProviderProbe({store:{snapshot},authorize:()=>authorize(permit),approvalMode,approve:d.approveProbe,fetcher:d.models.fetcher,adapterResolver:d.adapterPlugins?.resolve})(raw,signal,onPhase);}
   finally{probing=false;}
  }
 });
}
