/** AI-only grant edit contract. No renderer-provided path, root identity or approval. */
export type AiProjectGrantEdit=Readonly<{
 expectedRevision:string;
 projectId:string;
 operation:'grant'|'revoke';
}>;
export type AiProjectGrantRow=Readonly<{
 projectId:string;
 name:string;
 state:'authorized'|'not-authorized'|'unavailable';
 canGrant:boolean;
 canRevoke:boolean;
}>;
export type AiProjectGrantView=Readonly<{revision:string;projects:readonly AiProjectGrantRow[]}>;
export type AiProjectGrantOutcome='committed'|'unchanged'|'conflict'|'invalid'|'denied'|'busy'|'unavailable'|'unknown';
export type AiProjectGrantManage=
 | Readonly<{status:'ready';revision:string;projects:readonly AiProjectGrantRow[]}>
 | Readonly<{status:'unavailable'}>;
export const AI_PROJECT_AUTHORIZATION_MANAGE_ACTION='project-authorization-manage';
export const AI_PROJECT_AUTHORIZATION_EDIT_ACTION='project-authorization-edit';
const exact=(value:unknown,keys:readonly string[]):value is Record<string,unknown>=>
 !!value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===keys.length&&keys.every(k=>Object.hasOwn(value,k));
const OUTCOMES:readonly AiProjectGrantOutcome[]=['committed','unchanged','conflict','invalid','denied','busy','unavailable','unknown'];
export function parseAiProjectGrantOutcome(value:unknown):AiProjectGrantOutcome|null{
 return typeof value==='string'&&(OUTCOMES as readonly string[]).includes(value)?value as AiProjectGrantOutcome:null;
}
export function aiProjectGrantOutcomeHttpStatus(outcome:AiProjectGrantOutcome):number{
 switch(outcome){
  case 'committed':case 'unchanged':return 200;
  case 'conflict':case 'busy':return 409;
  case 'invalid':return 400;
  case 'denied':return 403;
  default:return 503;
 }
}
/** Only the management view is accepted: rows never carry paths, root tokens or receipts. */
export function parseAiProjectGrantManage(raw:unknown):Extract<AiProjectGrantManage,{status:'ready'}>|null{
 if(!exact(raw,['status','revision','projects'])||raw.status!=='ready'||typeof raw.revision!=='string'||!/^[a-f0-9]{64}$/.test(raw.revision)||!Array.isArray(raw.projects)||raw.projects.length>512)return null;
 const ids=new Set<string>(),projects:AiProjectGrantRow[]=[];
 for(const row of raw.projects){
  if(!exact(row,['projectId','name','state','canGrant','canRevoke']))return null;
  const {projectId,name,state,canGrant,canRevoke}=row;
  if(typeof projectId!=='string'||!/^[a-zA-Z0-9._-]{1,128}$/.test(projectId)||ids.has(projectId)||
   typeof name!=='string'||!name.trim()||name.length>1024||
   state!=='authorized'&&state!=='not-authorized'&&state!=='unavailable'||
   typeof canGrant!=='boolean'||typeof canRevoke!=='boolean')return null;
  ids.add(projectId);projects.push({projectId,name,state,canGrant,canRevoke});
 }
 return {status:'ready',revision:raw.revision,projects};
}
export function parseAiProjectGrantEdit(raw:unknown):AiProjectGrantEdit|null{
 try{
  if(!raw||typeof raw!=='object'||Array.isArray(raw)||![Object.prototype,null].includes(Object.getPrototypeOf(raw))||Reflect.ownKeys(raw).length!==3)return null;
  const values:Record<string,unknown>=Object.create(null);
  for(const key of ['expectedRevision','projectId','operation']){
   const d=Object.getOwnPropertyDescriptor(raw,key);
   if(!d||!d.enumerable||!('value' in d))return null;
   values[key]=d.value;
  }
  const {expectedRevision,projectId,operation}=values;
  if(typeof expectedRevision!=='string'||!/^[a-f0-9]{64}$/.test(expectedRevision)||
     typeof projectId!=='string'||!projectId||projectId.length>128||/[\u0000-\u001f\u007f]/.test(projectId)||
     operation!=='grant'&&operation!=='revoke')return null;
  return Object.freeze({expectedRevision,projectId,operation});
 }catch{return null;}
}
