import type {createAiProjectAdmission} from './ai-project-admission.ts';
import type {AiProjectAuthorizationControl} from './ai-project-authorization-wiring.ts';
/**
 * AI feature registration for a trusted local Host. No generic file API.
 * Text chat uses explicit project and request admission; no Agent tools.
 */
import {randomUUID,createHash} from 'node:crypto';
import {AI_PROJECT_AUTHORIZATION_READ_ACTION,type AiProjectAuthorizationState} from '../../../packages/contracts/ai-project-authorization-read.ts';
import {
 AI_PROJECT_AUTHORIZATION_EDIT_ACTION,
 AI_PROJECT_AUTHORIZATION_MANAGE_ACTION,
 aiProjectGrantOutcomeHttpStatus,
 parseAiProjectGrantEdit,
} from '../../../packages/contracts/ai-project-authorization.ts';
import {buildAiProjectGrantView} from './ai-project-authorization-manage.ts';
import {readAiProjectAuthorization} from './ai-project-authorization-read.ts';
import type {ProjectRuntime} from './project-runtime.ts';
import {parseAiImageInput} from './ai-image-input.ts';
import {checkIncomingWebpCodec} from '../../../packages/storage/ai-image-codec-probe.ts';
import {parseTitleRename} from '../../../packages/storage/ai-session-title.ts';
import {parseAiCatalog,type AiCatalogProfile} from '../../../packages/contracts/ai-model-catalog.ts';
import type {ApprovedCatalogStore} from './ai-approved-catalog.ts';
import type {CatalogApproval} from './ai-catalog-approval.ts';
import {currentAgentStatus} from './ai-agent-status.ts';
import type {LocalHostExtensionRequest} from './server.ts';
import type {createProviderManagement} from './ai-provider-management.ts';
import {createProjectChatRuntime,normalizeTurnDisplayName} from '../../../packages/ai/project-chat-runtime.ts';
import {createHostAiServices} from './ai-services.ts';
import {discoverProjectSessions,type IndexNativePort} from './ai-session-index.ts';
import type {ProjectSessionServiceDeps} from './ai-project-session-service.ts';
import type {GlobalModelDeps} from '../../../packages/ai/global-model-config.ts';

export interface AiHostConfig {
 readonly native:ProjectSessionServiceDeps['native']&IndexNativePort;
 readonly models:GlobalModelDeps;
 readonly providerManagement?:ReturnType<typeof createProviderManagement>;
 readonly catalogActivation?:{readonly store:ApprovedCatalogStore;readonly approve:CatalogApproval};
 /** Supplied only by trusted startup config. Never inferred from HTTP input. */
 readonly projects:readonly {readonly projectId:string;readonly rootToken:string}[];
 /** Internal: receipt authority could not be read; deny AI project admission until restored. */
 readonly projectAuthorityUnavailable?:boolean;
}
export interface AiHostDeps {
 readonly actorId:string;
 readonly runtime:ProjectSessionServiceDeps['runtime']&Partial<Pick<ProjectRuntime,'list'>>;
 readonly permission:ProjectSessionServiceDeps['permission'];
 readonly config:AiHostConfig;
 readonly isDisposed:()=>boolean;
 /** Composed only by trusted startup on a locked development Store. */
 readonly projectAdmission?:Pick<ReturnType<typeof createAiProjectAdmission>,'rootToken'|'grantRoot'|'projectIds'|'isRestricted'|'begin'>;
 /** Management/edit capability; absent on read-only or legacy Hosts. */
 readonly projectAuthorization?:AiProjectAuthorizationControl;
}
const PROJECT_ACTIONS=new Set(['/api/extensions/ai/projects','/api/extensions/ai/list','/api/extensions/ai/create','/api/extensions/ai/read','/api/extensions/ai/read-turns','/api/extensions/ai/read-image-turns','/api/extensions/ai/read-turn-images','/api/extensions/ai/session-titles','/api/extensions/ai/rename-session','/api/extensions/ai/turn-capabilities','/api/extensions/ai/models','/api/extensions/ai/model-visuals','/api/extensions/ai/model-catalog','/api/extensions/ai/model-catalog-state','/api/extensions/ai/model-catalog-stage','/api/extensions/ai/send','/api/extensions/ai/send-images','/api/extensions/ai/cancel','/api/extensions/ai/credential-status','/api/extensions/ai/credential-set','/api/extensions/ai/credential-clear','/api/extensions/ai/connection-test','/api/extensions/ai/agent-status']);
type Reply={readonly httpStatus:number;readonly body:unknown};
const reply=(httpStatus:number,body:unknown):Reply=>({httpStatus,body});
const rejected=()=>reply(403,{status:'unavailable'});
const invalid=()=>reply(400,{status:'invalid'});
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v);
function exact(body:Record<string,unknown>,keys:readonly string[]):boolean{
 return Object.keys(body).length===keys.length&&keys.every(k=>Object.hasOwn(body,k));
}
import {defaultAiAdapterVisual} from '../../../packages/contracts/ai-adapter-visual.ts';
import type {CommittedTurn,ProjectedMessage} from '../../../packages/storage/ai-turn-metadata.ts';
import type {AiConversationTurn,AiTurnMessage} from '../../../packages/contracts/ai-turn-view.ts';
function turnViewMessage(row:ProjectedMessage,images=false):AiTurnMessage{
 const {commit,metadata:m,metadataState}=row;
 return {revision:commit.revision,role:commit.message.role,content:commit.message.content,chars:Array.from(commit.message.content).length,metadataState,
  ...(images&&commit.message.images?.length?{images:commit.message.images.map(({mimeType,bytes})=>({mimeType,bytes}))}:{}),
  ...(m?{turnId:m.turnId,at:m.at,model:{profileId:m.model.profileId,label:m.model.label,wireModel:m.model.wireModel},...(m.role==='user'?{displayName:m.displayName}:{})}:{})};
}
function turnView(t:CommittedTurn,images=false):AiConversationTurn{
 return {turnId:t.turnId,status:t.status,...(t.user?{user:turnViewMessage(t.user,images)}:{}),...(t.assistant?{assistant:turnViewMessage(t.assistant)}:{}),...(t.metrics?{metrics:t.metrics}:{}),metricsState:t.metrics?'recorded':t.metricsState??'missing'};
}
export function createAiHostExtension(deps:AiHostDeps){
 const roots=new Map<string,string>();
 for(const p of deps.config.projects){
  if(typeof p.projectId!=='string'||!p.projectId||p.projectId.length>128||roots.has(p.projectId)||
   typeof p.rootToken!=='string'||!/^\d+:\d+:\d+$/.test(p.rootToken))throw Error('invalid AI project config');
  roots.set(p.projectId,p.rootToken);
 }
 const rootFor=(id:string)=>deps.projectAdmission?deps.projectAdmission.rootToken(id):roots.get(id);
 const isGranted=(id:string)=>deps.projectAdmission?deps.projectAdmission.grantRoot(id)!==undefined:roots.has(id);
 const isRestricted=(id:string)=>deps.projectAdmission?.isRestricted(id)===true;
 const grantedIds=()=>deps.projectAdmission?.projectIds()??[...roots.keys()];
 const projectState=(projectId:string):AiProjectAuthorizationState=>{
  try{
   if(deps.isDisposed()||deps.config.projectAuthorityUnavailable||isRestricted(projectId))return 'unavailable';
   const handle=deps.runtime.assertUsable(projectId);
   if(deps.permission.authorize({actorId:deps.actorId,action:'read',resourcePath:'',providerId:handle.providerId}).allowed!==true)return 'unavailable';
   const root=rootFor(projectId);
   if(root===undefined)return 'not-authorized';
   return handle.rootToken===root?'authorized':'unavailable';
  }catch{return 'unavailable';}
 };
 const allowProject=(projectId:string)=>rootFor(projectId)!==undefined&&projectState(projectId)==='authorized';
 const services=createHostAiServices({actorId:deps.actorId,sessions:{
  runtime:deps.runtime,permission:deps.permission,actorId:deps.actorId,native:deps.config.native,
  allow:(projectId,_sessionId,_op)=>allowProject(projectId),
 },models:deps.config.models});
 const manager=deps.config.providerManagement;
 const index=(projectId:string)=>discoverProjectSessions({runtime:deps.runtime,permission:deps.permission,
  actorId:deps.actorId,native:deps.config.native,allowProject},projectId);
 // A staged catalog is durable but is NOT the live transport catalog.
 // Read it from the authenticated store on every state request, not from renderer memory.
 const catalogState=()=>{
  const active=services.models.catalogFor(deps.actorId);
  const activation=deps.config.catalogActivation;
  const catalog=activation?activation.store.load(active):active;
  const encode=(value:unknown)=>JSON.stringify(parseAiCatalog(value));
  const bytes=encode(catalog);
  return {catalog,activeCount:active.length,pending:bytes!==encode(active),
   revision:createHash('sha256').update(bytes).digest('hex'),canStage:!!activation};
 };
 let approvalPending=false;
 const creation=new Set<string>();
 const active=new Map<string,{clientKey:string;projectId:string;projectDataId:string;sessionId:string;controller:AbortController}>();
 const allowedWrite=(projectId:string)=>{
  try{
   if(!allowProject(projectId))return false;
   const h=deps.runtime.assertUsable(projectId);
   return deps.permission.authorize({actorId:deps.actorId,action:'write',resourcePath:'',providerId:h.providerId}).allowed===true;
  }catch{return false;}
 };

 async function handlePost(path:string,body:Record<string,unknown>,request:LocalHostExtensionRequest):Promise<Reply|null>{
   if(path==='/api/extensions/ai/'+AI_PROJECT_AUTHORIZATION_READ_ACTION){
    const permitted=()=>request.isAuthorized()&&!request.signal.aborted&&!deps.isDisposed();
    if(!permitted())return rejected();
    if(!exact(body,[]))return invalid();
    const list=deps.runtime.list;
    const view=list?readAiProjectAuthorization(()=>list.call(deps.runtime),projectState):null;
    if(!permitted())return rejected();
    return view?reply(200,view):reply(501,{status:'unavailable'});
   }
   if(path==='/api/extensions/ai/'+AI_PROJECT_AUTHORIZATION_MANAGE_ACTION){
    const permitted=()=>request.isAuthorized()&&!request.signal.aborted&&!deps.isDisposed();
    if(!permitted())return rejected();
    if(!exact(body,[]))return invalid();
    const control=deps.projectAuthorization,list=deps.runtime.list;
    if(!control||!list)return reply(501,{status:'unavailable'});
    const snapshot=control.snapshot();
    if(snapshot.status!=='ready')return reply(503,{status:'unavailable'});
    const view=buildAiProjectGrantView({
     revision:snapshot.revision,visible:list.call(deps.runtime),grantedIds:grantedIds(),
     stateOf:projectState,isGranted,isRestricted,
    });
    if(!permitted())return rejected();
    return view?reply(200,{status:'ready',...view}):reply(503,{status:'unavailable'});
   }
   if(path==='/api/extensions/ai/'+AI_PROJECT_AUTHORIZATION_EDIT_ACTION){
    const permitted=()=>request.isAuthorized()&&!request.signal.aborted&&!deps.isDisposed();
    if(!permitted())return rejected();
    const edit=parseAiProjectGrantEdit(body);
    if(!edit)return invalid();
    const control=deps.projectAuthorization;
    if(!control)return reply(501,{status:'unavailable'});
    const outcome=await control.edit(edit,{signal:request.signal,isAuthorized:permitted});
    return reply(aiProjectGrantOutcomeHttpStatus(outcome),{status:outcome});
   }
   if(path.startsWith('/api/extensions/ai/')&&manager?.adapterPlugins){await manager.adapterPlugins.ready;}
   if(path.startsWith('/api/extensions/ai/provider-settings-')){
    if(!manager)return null;
    const permit=()=>request.isAuthorized()&&!deps.isDisposed()&&!request.signal.aborted;
    if(!permit())return rejected();
    try{
     if(path==='/api/extensions/ai/provider-settings-adapters-list'){
      if(!manager.adapterPlugins)return null;
      if(!exact(body,[]))return invalid();
      const plugins=await manager.adapterPlugins.list();
      return permit()?reply(200,{status:'ready',plugins}):rejected();
     }
     if(path==='/api/extensions/ai/provider-settings-adapters-set'){
      if(!manager.adapterPlugins)return null;
      if(!exact(body,['id','enabled','expectedEnabled']))return invalid();
      if(active.size||manager.isProbing())return reply(409,{status:'busy'});
      const result=await manager.adapterPlugins.setEnabled(body.id,body.enabled,body.expectedEnabled,permit);
      return permit()?reply(result.status==='ready'?200:409,result):rejected();
     }
     if(path==='/api/extensions/ai/provider-settings-read'){
      if(!exact(body,[]))return invalid();
      return reply(200,{status:'ready',state:manager.state()});
     }
     if(path==='/api/extensions/ai/provider-settings-mode'){
      if(!exact(body,['mode','remember','expectedMode']))return invalid();
      const result=await manager.changeApprovalMode(body.mode,body.remember,body.expectedMode,permit,request.signal);
      return permit()?reply(result.status==='ready'?200:409,result):rejected();
     }
     if(path==='/api/extensions/ai/provider-settings-save'){
      const progress=body.progress===true,hasMode=Object.hasOwn(body,'expectedApprovalMode');
      if(!exact(body,['catalog','edits','expectedRevision',...(progress?['progress']:[]),...(hasMode?['expectedApprovalMode']:[])]))return invalid();
      if(hasMode&&body.expectedApprovalMode!==manager.effectiveApprovalMode())return reply(409,{status:'conflict'});
      const result=await manager.save(body.catalog,body.edits,body.expectedRevision,permit,request.signal,progress?phase=>request.stream({type:'provider-phase',phase}):undefined);
      return permit()?reply(result.status==='ready'?200:409,result):rejected();
     }
     if(path==='/api/extensions/ai/provider-settings-probe'){
      const progress=body.progress===true,hasMode=Object.hasOwn(body,'expectedApprovalMode');
      if(!exact(body,['probe',...(progress?['progress']:[]),...(hasMode?['expectedApprovalMode']:[])]))return invalid();
      if(hasMode&&body.expectedApprovalMode!==manager.effectiveApprovalMode())return reply(409,{status:'conflict'});
      if(active.size>=4)return reply(409,{status:'busy'});
      const result=await manager.probe(body.probe,permit,request.signal,progress?phase=>request.stream({type:'provider-phase',phase}):undefined);
      return permit()?reply(result.status==='ready'?200:409,result):rejected();
     }
     return null;
    }catch{return reply(409,{status:'unavailable'});}
   }
   if(!PROJECT_ACTIONS.has(path))return null;
   if(!request.isAuthorized())return rejected();
   // Enumeration is read-only, uses the same current admission check as every
   // AI operation, and returns IDs only (never root paths or identity tokens).
   if(path==='/api/extensions/ai/projects'){
    if(!exact(body,[]))return invalid();
    const projectIds=(deps.projectAdmission?.projectIds()??[...roots.keys()]).filter(allowProject);
    if(!request.isAuthorized()||deps.isDisposed())return rejected();
    return reply(200,{status:'ready',projectIds});
   }
   const projectId=body.projectId;
   if(typeof projectId!=='string'||!projectId||projectId.length>128)return invalid();
   const settings=['/api/extensions/ai/credential-status','/api/extensions/ai/credential-set','/api/extensions/ai/credential-clear','/api/extensions/ai/connection-test'].includes(path);
   if(manager&&(settings||['/api/extensions/ai/model-catalog','/api/extensions/ai/model-catalog-state','/api/extensions/ai/model-catalog-stage'].includes(path)))return allowProject(projectId)?reply(409,{status:'unavailable'}):rejected();
   if(path==='/api/extensions/ai/model-catalog-stage'){
    const versioned=exact(body,['projectId','catalog','expectedRevision']);
    if(!versioned&&!exact(body,['projectId','catalog']))return invalid();
    if(versioned&&(typeof body.expectedRevision!=='string'||!/^[a-f0-9]{64}$/.test(body.expectedRevision)))return invalid();
    const activation=deps.config.catalogActivation;
    if(!activation||!request.isAuthorized()||!allowedWrite(projectId)||request.signal.aborted)return rejected();
    let next:readonly AiCatalogProfile[];
    try{next=parseAiCatalog(body.catalog);if(Buffer.byteLength(JSON.stringify(next,null,2)+'\n','utf8')>65536)return invalid();}catch{return invalid();}
    if(approvalPending)return reply(409,{status:'busy'});
    approvalPending=true;
    try{
     const before=catalogState();
     // Old clients cannot overwrite a pending approved catalog they cannot see.
     if(versioned?before.revision!==body.expectedRevision:before.pending)return reply(409,{status:'conflict'});
     if(!await activation.approve(next,request.signal))return reply(409,{status:'cancelled'});
     if(!request.isAuthorized()||request.signal.aborted||!allowedWrite(projectId))return rejected();
     if(catalogState().revision!==before.revision)return reply(409,{status:'conflict'});
     activation.store.save(next);
     return reply(200,{status:'ready',restartRequired:true});
    }catch{return reply(409,{status:'unavailable'});}
    finally{approvalPending=false;}
   }
   if(settings){
    if(!exact(body,path==='/api/extensions/ai/credential-set'?['projectId','profileId','secret']:['projectId','profileId'])||
     typeof body.profileId!=='string'||!/^[a-zA-Z0-9._-]{1,128}$/.test(body.profileId)||
     (path==='/api/extensions/ai/credential-set'&&(typeof body.secret!=='string'||!/^[\x21-\x7e]{1,2560}$/.test(body.secret))))return invalid();
   }else if(path==='/api/extensions/ai/send-images'){
    const fields=['projectId','projectDataId','sessionId','profileId','content','turnProtocol','displayName','imageProtocol'];
    if(!exact(body,[...fields,...(Object.hasOwn(body,'images')?['images']:[])])||body.turnProtocol!==1||body.imageProtocol!==1||normalizeTurnDisplayName(body.displayName)===null||
     !uuid(body.projectDataId)||!uuid(body.sessionId)||typeof body.profileId!=='string'||!/^[a-zA-Z0-9._-]{1,128}$/.test(body.profileId)||
     typeof body.content!=='string'||(!body.content&&!Object.hasOwn(body,'images'))||Buffer.byteLength(body.content,'utf8')>65536)return invalid();
   }else if(path==='/api/extensions/ai/send'){
    const legacy=exact(body,['projectId','projectDataId','sessionId','profileId','content']);
    const extended=exact(body,['projectId','projectDataId','sessionId','profileId','content','turnProtocol','displayName'])&&body.turnProtocol===1&&normalizeTurnDisplayName(body.displayName)!==null;
    if((!legacy&&!extended)||!uuid(body.projectDataId)||!uuid(body.sessionId)||
     typeof body.profileId!=='string'||!/^[a-zA-Z0-9._-]{1,128}$/.test(body.profileId)||
     typeof body.content!=='string'||!body.content||Buffer.byteLength(body.content,'utf8')>65536)return invalid();
   }else if(path==='/api/extensions/ai/cancel'){
    if(!exact(body,['projectId','projectDataId','sessionId','requestId'])||!uuid(body.projectDataId)||!uuid(body.sessionId)||!uuid(body.requestId))return invalid();
   }else if(path==='/api/extensions/ai/session-titles'){
    if(!exact(body,['projectId','projectDataId','sessionIds'])||!uuid(body.projectDataId)||!Array.isArray(body.sessionIds)||body.sessionIds.length<1||body.sessionIds.length>8||!body.sessionIds.every(uuid)||new Set(body.sessionIds).size!==body.sessionIds.length)return invalid();
   }else if(path==='/api/extensions/ai/rename-session'){
    if(!exact(body,['projectId','projectDataId','sessionId','rename'])||!uuid(body.projectDataId)||!uuid(body.sessionId)||!parseTitleRename(body.rename))return invalid();
   }else if(path==='/api/extensions/ai/read-turn-images'){
    if(!exact(body,['projectId','projectDataId','sessionId','revision'])||!uuid(body.projectDataId)||!uuid(body.sessionId)||typeof body.revision!=='number'||!Number.isSafeInteger(body.revision)||body.revision<1||body.revision>512)return invalid();
   }else if(path==='/api/extensions/ai/read'||path==='/api/extensions/ai/read-turns'||path==='/api/extensions/ai/read-image-turns'){
    if(!exact(body,['projectId','projectDataId','sessionId'])||!uuid(body.projectDataId)||!uuid(body.sessionId))return invalid();
   }else if(!exact(body,['projectId']))return invalid();
   if(!allowProject(projectId))return rejected();
   try{
    if(path==='/api/extensions/ai/turn-capabilities')return request.isAuthorized()?reply(200,{status:'ready',turnProtocol:1,...(typeof deps.config.native.validateImage==='function'?{imageProtocol:1}:{})}):rejected();
    if(path==='/api/extensions/ai/agent-status')return reply(200,currentAgentStatus());
    if(settings){
     const profileId=body.profileId as string;
     if(!request.isAuthorized()||!allowProject(projectId))return rejected();
     if(path==='/api/extensions/ai/credential-status'){
      const result=services.models.credentialStatus(deps.actorId,profileId);
      return reply(result.status==='ready'?200:403,result);
     }
     if(path==='/api/extensions/ai/connection-test'){
      const controller=new AbortController(),forward=()=>controller.abort();
      request.signal.addEventListener('abort',forward,{once:true});
      const timer=setInterval(()=>{if(!request.isAuthorized()||!allowProject(projectId))controller.abort();},250);
      try{
       if(request.signal.aborted||!request.isAuthorized()||!allowProject(projectId))return rejected();
       const result=await services.models.testConnection(deps.actorId,profileId,controller.signal);
       if(!request.isAuthorized()||!allowProject(projectId))return rejected();
       return reply(result.status==='ready'?200:409,result);
      }finally{clearInterval(timer);request.signal.removeEventListener('abort',forward);controller.abort();}
     }
     if(!allowedWrite(projectId))return rejected();
     const result=path==='/api/extensions/ai/credential-set'
      ?services.models.setCredential(deps.actorId,profileId,body.secret as string)
      :services.models.clearCredential(deps.actorId,profileId);
     return reply(result.status==='ready'?200:409,result);
    }
    if(path==='/api/extensions/ai/model-visuals'){
     const permit=()=>request.isAuthorized()&&!request.signal.aborted&&allowProject(projectId);
     if(!permit())return rejected();
     const rows=manager?manager.models()?.listVisuals(deps.actorId)??[]:
      services.models.list(deps.actorId).map(p=>({profileId:p.id,wireModel:p.model,source:'default' as const,visual:defaultAiAdapterVisual()}));
     return permit()?reply(200,{status:'ready',visuals:rows}):rejected();
    }
    if(path==='/api/extensions/ai/models')return reply(200,{status:'ready',profiles:manager?manager.models()?.listWithLimits(deps.actorId)??[]:services.models.list(deps.actorId),...(manager?{groups:manager.modelGroups()}: {})});
    if(path==='/api/extensions/ai/model-catalog-state'){
     if(!request.isAuthorized()||!allowProject(projectId))return rejected();
     return reply(200,{status:'ready',...catalogState()});
    }
    if(path==='/api/extensions/ai/model-catalog'){
     if(!request.isAuthorized()||!allowProject(projectId))return rejected();
     return reply(200,{status:'ready',catalog:services.models.catalogFor(deps.actorId)});
    }
    if(path==='/api/extensions/ai/cancel'){
     const run=active.get(body.requestId as string);
     if(!run||run.clientKey!==request.clientKey||run.projectId!==projectId||
      run.projectDataId!==body.projectDataId||run.sessionId!==body.sessionId)return rejected();
     run.controller.abort();return reply(200,{status:'cancelled'});
    }
    if(path==='/api/extensions/ai/send'||path==='/api/extensions/ai/send-images'){
     const imageMode=path==='/api/extensions/ai/send-images';
     const ref={projectId,projectDataId:body.projectDataId as string,sessionId:body.sessionId as string};
     const profileId=body.profileId as string,content=body.content as string;
     const permit=()=>request.isAuthorized()&&allowedWrite(projectId);
     const boundModels=manager?manager.models():services.models;
     if(!permit()||!boundModels)return rejected();
     const model=boundModels.list(deps.actorId).find(p=>p.id===profileId);
     if(!model)return rejected();
     if(imageMode&&typeof deps.config.native.validateImage!=='function')return reply(409,{status:'unavailable'});
     const chat=manager?createProjectChatRuntime({actorId:deps.actorId,sessions:services.sessions,models:boundModels}):services.chat;
     const found=await index(projectId);
     if(found.status!=='ready'||found.projectDataId!==ref.projectDataId||!found.sessionIds.includes(ref.sessionId)||!permit())return rejected();
     if(imageMode&&Object.hasOwn(body,'images')&&(!('supportsImages' in model)||model.supportsImages!==true))return reply(409,{status:'failed',code:'capability'});
     if(active.size+(manager?.isProbing()?1:0)>=4||[...active.values()].some(r=>r.projectId===projectId&&r.sessionId===ref.sessionId))return reply(409,{status:'busy'});
     const controller=new AbortController(),requestId=randomUUID();
     const forward=()=>controller.abort();
     request.signal.addEventListener('abort',forward,{once:true});
     if(request.signal.aborted)controller.abort();
     active.set(requestId,{...ref,clientKey:request.clientKey,controller});
     const timer=setInterval(()=>{if(!permit())controller.abort();},250);
     try{
      if(!permit()||controller.signal.aborted)return rejected();
      const extended=body.turnProtocol===1;
      const images=imageMode&&Object.hasOwn(body,'images')?parseAiImageInput({imageProtocol:body.imageProtocol,images:body.images}):undefined;
      if(images===null)return invalid();
      if(!permit()||controller.signal.aborted)return rejected();
      const codec=images?checkIncomingWebpCodec(images,deps.config.native.validateImage?.bind(deps.config.native)):'ready';
      if(!permit()||controller.signal.aborted)return rejected();
      if(codec!=='ready')return reply(409,{status:'failed',code:codec==='unavailable'?'webp-codec-unavailable':'webp-codec-unconfirmed'});
      request.stream({type:'accepted',requestId,...(extended?{turnProtocol:1}:{}),...(imageMode?{imageProtocol:1}:{})});
      const result=await chat.send(ref,profileId,content,event=>{
       if(!permit()){controller.abort();throw Error('run authorization revoked');}
       if(!controller.signal.aborted||event.type==='turn-cancelled')request.stream({type:'event',event});
      },controller.signal,extended?{turnId:requestId,displayName:normalizeTurnDisplayName(body.displayName)!,permit,...(imageMode?{imageProtocol:1 as const,...(images?{images}:{})}:{})}:undefined);
      if(!permit())return rejected();
      return reply(200,result);
     }finally{
      clearInterval(timer);request.signal.removeEventListener('abort',forward);controller.abort();active.delete(requestId);
     }
    }
    if(path==='/api/extensions/ai/create'){
     if(creation.has(projectId))return reply(409,{status:'conflict'});
     creation.add(projectId);
     try{
      const list=await index(projectId);
      if(list.status!=='ready')return rejected();
      if(list.sessionIds.length>=256)return reply(409,{status:'conflict'});
      const result=await services.sessions.create(projectId,randomUUID(),list.projectDataId);
      if(!allowProject(projectId))return rejected();
      return reply(result.status==='ready'?200:result.status==='unknown'?202:409,result);
     }finally{creation.delete(projectId);}
    }
    const list=await index(projectId);
    if(list.status!=='ready'||!allowProject(projectId))return rejected();
    if(path==='/api/extensions/ai/list')return reply(200,manager?{...list,selectionScope:manager.selectionScope()}:list);
    if(path==='/api/extensions/ai/session-titles'){
     const permit=()=>request.isAuthorized()&&!request.signal.aborted&&allowProject(projectId);
     const projectDataId=body.projectDataId as string,ids=body.sessionIds as string[];
     if(!permit()||list.projectDataId!==projectDataId||!ids.every(id=>list.sessionIds.includes(id)))return rejected();
     const titles=[];
     for(const sessionId of ids){
      if(!permit())return rejected();
      const t=await services.sessions.readTitle({projectId,projectDataId,sessionId},permit);
      if(!permit())return rejected();
      titles.push(t.status==='ready'?{sessionId,status:'ready',revision:t.revision,head:t.head,title:t.title}:{sessionId,status:'unconfirmed'});
     }
     return permit()?reply(200,{status:'ready',projectDataId,titles}):rejected();
    }
    const projectDataId=body.projectDataId as string,sessionId=body.sessionId as string;
    if(list.projectDataId!==projectDataId||!list.sessionIds.includes(sessionId))return rejected();
    if(path==='/api/extensions/ai/rename-session'){
     const permit=()=>request.isAuthorized()&&!request.signal.aborted&&allowedWrite(projectId);
     if(!permit())return rejected();
     if([...active.values()].some(r=>r.projectId===projectId&&r.sessionId===sessionId))return reply(409,{status:'busy'});
     const rename=parseTitleRename(body.rename)!;
     const r=await services.sessions.renameTitle({projectId,projectDataId,sessionId},rename,permit);
     if(!permit())return rejected();
     return reply(r.status==='committed'||r.status==='duplicate'?200:r.status==='unknown'?202:r.status==='invalid'?400:409,r);
    }
    if(path==='/api/extensions/ai/read-turn-images'){
     const permit=()=>request.isAuthorized()&&!request.signal.aborted&&allowProject(projectId);
     if(!permit())return rejected();
     const result=await services.sessions.readTurnImages({projectId,projectDataId,sessionId},body.revision as number,permit);
     if(!permit())return rejected();
     if(result.status!=='ready')return reply(409,{status:'unavailable'});
     return reply(200,{status:'ready',images:result.images.map(x=>({mimeType:x.reference.mimeType,base64:x.data.toString('base64')}))});
    }
    if(path==='/api/extensions/ai/read-turns'||path==='/api/extensions/ai/read-image-turns'){
     const imageMode=path==='/api/extensions/ai/read-image-turns';
     const permit=()=>request.isAuthorized()&&allowProject(projectId);
     const result=await services.sessions.readTurns({projectId,projectDataId,sessionId},permit);
     if(!permit()||result.status!=='ready')return rejected();
     if(!imageMode&&result.turns.some(t=>t.user?.commit.message.images?.length))return reply(409,{status:'unavailable'});
     return reply(200,{status:'ready',revision:result.revision,turns:result.turns.map(t=>turnView(t,imageMode))});
    }
    const result=await services.sessions.read({projectId,projectDataId,sessionId});
    if(!allowProject(projectId))return rejected();
    return result.status==='ready'&&!result.messages.some(m=>m.images?.length)?reply(200,result):rejected();
   }catch{return rejected();}
 }
 return Object.freeze({
  async handlePost(path:string,body:Record<string,unknown>,request:LocalHostExtensionRequest):Promise<Reply|null>{
   const key=body.projectId,gate=deps.projectAdmission;
   if(!gate||!PROJECT_ACTIONS.has(path)||path==='/api/extensions/ai/projects'||typeof key!=='string'||!key||key.length>128){
    return handlePost(path,body,request);
   }
   if(!request.isAuthorized()||request.signal.aborted||deps.isDisposed())return rejected();
   const release=gate.begin(key);
   if(!release)return rejected();
   try{return await handlePost(path,body,request);}
   finally{release();}
  },
 });
}
