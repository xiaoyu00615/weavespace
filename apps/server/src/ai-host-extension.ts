/**
 * AI feature registration for a trusted local Host. No generic file API.
 * First registration exposes discovery/create/read only; model invocation
 * is deliberately not reachable until project-scoped run admission is wired.
 */
import {randomUUID} from 'node:crypto';
import {createHostAiServices,type HostAiServicesDeps} from './ai-services.ts';
import {discoverProjectSessions,type IndexNativePort} from './ai-session-index.ts';
import type {ProjectSessionServiceDeps} from './ai-project-session-service.ts';
import type {GlobalModelDeps} from '../../../packages/ai/global-model-config.ts';

export interface AiHostConfig {
 readonly native:ProjectSessionServiceDeps['native']&IndexNativePort;
 readonly models:GlobalModelDeps;
 /** Supplied only by trusted startup config. Never inferred from HTTP input. */
 readonly projects:readonly {readonly projectId:string;readonly rootToken:string}[];
}
export interface AiHostDeps {
 readonly actorId:string;
 readonly runtime:ProjectSessionServiceDeps['runtime'];
 readonly permission:ProjectSessionServiceDeps['permission'];
 readonly config:AiHostConfig;
 readonly isDisposed:()=>boolean;
}
type Reply={readonly httpStatus:number;readonly body:unknown};
const reply=(httpStatus:number,body:unknown):Reply=>({httpStatus,body});
const rejected=()=>reply(403,{status:'unavailable'});
const invalid=()=>reply(400,{status:'invalid'});
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v);
function exact(body:Record<string,unknown>,keys:readonly string[]):boolean{
 return Object.keys(body).length===keys.length&&keys.every(k=>Object.hasOwn(body,k));
}
export function createAiHostExtension(deps:AiHostDeps){
 const roots=new Map<string,string>();
 for(const p of deps.config.projects){
  if(typeof p.projectId!=='string'||!p.projectId||p.projectId.length>128||roots.has(p.projectId)||
   typeof p.rootToken!=='string'||!/^\d+:\d+:\d+$/.test(p.rootToken))throw Error('invalid AI project config');
  roots.set(p.projectId,p.rootToken);
 }
 const allowProject=(projectId:string)=>{
  try{
   if(deps.isDisposed()||!roots.has(projectId))return false;
   const handle=deps.runtime.assertUsable(projectId);
   return handle.rootToken===roots.get(projectId)&&deps.permission.authorize({actorId:deps.actorId,
    action:'read',resourcePath:'',providerId:handle.providerId}).allowed===true;
  }catch{return false;}
 };
 const services=createHostAiServices({actorId:deps.actorId,sessions:{
  runtime:deps.runtime,permission:deps.permission,actorId:deps.actorId,native:deps.config.native,
  allow:(projectId,_sessionId,_op)=>allowProject(projectId),
 },models:deps.config.models});
 const index=(projectId:string)=>discoverProjectSessions({runtime:deps.runtime,permission:deps.permission,
  actorId:deps.actorId,native:deps.config.native,allowProject},projectId);
 const creation=new Set<string>();
 return Object.freeze({
  async handlePost(path:string,body:Record<string,unknown>):Promise<Reply|null>{
   if(!['/api/extensions/ai/list','/api/extensions/ai/create','/api/extensions/ai/read'].includes(path))return null;
   const projectId=body.projectId;
   if(typeof projectId!=='string'||!projectId||projectId.length>128)return invalid();
   if(path==='/api/extensions/ai/read'){
    if(!exact(body,['projectId','projectDataId','sessionId'])||!uuid(body.projectDataId)||!uuid(body.sessionId))return invalid();
   }else if(!exact(body,['projectId']))return invalid();
   if(!allowProject(projectId))return rejected();
   try{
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
    if(path==='/api/extensions/ai/list')return reply(200,list);
    const projectDataId=body.projectDataId as string,sessionId=body.sessionId as string;
    if(list.projectDataId!==projectDataId||!list.sessionIds.includes(sessionId))return rejected();
    const result=await services.sessions.read({projectId,projectDataId,sessionId});
    if(!allowProject(projectId))return rejected();
    return result.status==='ready'?reply(200,result):rejected();
   }catch{return rejected();}
  },
 });
}
