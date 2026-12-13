/** Canonical bounded title records. No filesystem or authority here. */
import type {SessionScope} from './ai-session-transaction.ts';
import {normalizeSessionTitle} from '../contracts/ai-session-title.ts';
export const MAX_TITLE_REVISIONS=64;
export const MAX_TITLE_RECORD_BYTES=1024;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const DIGEST=/^[a-f0-9]{64}$/;
const uuid=(v:unknown):v is string=>typeof v==='string'&&UUID.test(v);
const digest=(v:unknown):v is string=>typeof v==='string'&&DIGEST.test(v);
export interface TitleRecordInput {readonly revision:number;readonly parent:string|null;readonly mutationId:string;readonly title:string}
export interface TitleRecord extends TitleRecordInput,SessionScope {readonly version:1}
export interface TitleRenameRequest {readonly expectedRevision:number;readonly expectedHead:string|null;readonly mutationId:string;readonly title:string}
function fields(value:unknown,keys:readonly string[]):Record<string,unknown>|null{
 if(!value||typeof value!=='object'||Array.isArray(value))return null;
 const proto=Object.getPrototypeOf(value);if(proto!==Object.prototype&&proto!==null||Reflect.ownKeys(value).length!==keys.length)return null;
 const out:Record<string,unknown>=Object.create(null);
 for(const k of keys){const d=Object.getOwnPropertyDescriptor(value,k);if(!d||!d.enumerable||!('value'in d))return null;out[k]=d.value;}
 return out;
}
export function titleScope(value:unknown):SessionScope|null{
 try{const s=fields(value,['projectDataId','sessionId']);return s&&uuid(s.projectDataId)&&uuid(s.sessionId)?Object.freeze({projectDataId:s.projectDataId,sessionId:s.sessionId}):null;}catch{return null;}
}
const revision=(v:unknown,min:number,max:number):v is number=>typeof v==='number'&&Number.isInteger(v)&&!Object.is(v,-0)&&v>=min&&v<=max;
export function titleSlotName(n:number):string|null{return revision(n,1,MAX_TITLE_REVISIONS+1)?'title-'+String(n).padStart(6,'0')+'.json':null;}
export function parseTitleRename(value:unknown):TitleRenameRequest|null{
 try{
  const r=fields(value,['expectedRevision','expectedHead','mutationId','title']);
  if(!r||!revision(r.expectedRevision,0,MAX_TITLE_REVISIONS)||!(r.expectedRevision===0?r.expectedHead===null:digest(r.expectedHead))||!uuid(r.mutationId))return null;
  const title=normalizeSessionTitle(r.title);if(title===null||title!==r.title)return null;
  return Object.freeze({expectedRevision:r.expectedRevision,expectedHead:r.expectedHead as string|null,mutationId:r.mutationId,title});
 }catch{return null;}
}
export function encodeSessionTitle(scope:SessionScope,input:TitleRecordInput):string|null{
 try{
  const s=titleScope(scope),r=fields(input,['revision','parent','mutationId','title']);
  if(!s||!r||!revision(r.revision,1,MAX_TITLE_REVISIONS)||!(r.revision===1?r.parent===null:digest(r.parent))||!uuid(r.mutationId))return null;
  const title=normalizeSessionTitle(r.title);if(title===null||title!==r.title)return null;
  const raw=JSON.stringify({version:1,...s,revision:r.revision,parent:r.parent,mutationId:r.mutationId,title});
  return Buffer.byteLength(raw,'utf8')<=MAX_TITLE_RECORD_BYTES?raw:null;
 }catch{return null;}
}
export function decodeSessionTitle(scope:SessionScope,n:number,raw:string):TitleRecord|null{
 try{
  if(typeof raw!=='string'||raw.length>MAX_TITLE_RECORD_BYTES||Buffer.byteLength(raw,'utf8')>MAX_TITLE_RECORD_BYTES)return null;
  const s=titleScope(scope),r=fields(JSON.parse(raw),['version','projectDataId','sessionId','revision','parent','mutationId','title']);
  if(!s||!r||r.version!==1||r.projectDataId!==s.projectDataId||r.sessionId!==s.sessionId||r.revision!==n)return null;
  if(encodeSessionTitle(s,{revision:r.revision,parent:r.parent,mutationId:r.mutationId,title:r.title} as TitleRecordInput)!==raw)return null;
  return Object.freeze({version:1,...s,revision:n,parent:r.parent as string|null,mutationId:r.mutationId as string,title:r.title as string});
 }catch{return null;}
}
