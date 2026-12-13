/**
 * AI-UX-02: pure metadata codec and committed-history projection.
 * Only trusted, recovered V1 commits may be supplied by the caller.
 * This module grants no access, does not publish files and cannot attest
 * that a supplied digest was actually committed. It never mutates V1 data.
 */
import type { SessionScope, SessionMessage } from './ai-session-transaction.ts';
import {parseRunMetrics,type RunMetrics} from '../contracts/ai-run-metrics.ts';
import { MAX_SESSION_MESSAGE_BYTES, MAX_SESSION_SEGMENTS } from './ai-session-transaction.ts';

export const MAX_TURN_METADATA_BYTES=4096;
export interface CommittedMessage {
 readonly digest:string; readonly revision:number; readonly message:SessionMessage;
}
export interface TurnModelSnapshot {
 readonly profileId:string; readonly label:string; readonly wireModel:string;
}
interface MessageBase {
 readonly turnId:string; readonly model:TurnModelSnapshot; readonly at:string; readonly chars:number;
}
export type MessageMetadata =
 | (MessageBase & {readonly role:'user';readonly displayName:string})
 | (MessageBase & {readonly role:'assistant';readonly userDigest:string});
export interface StoredRunMetrics {readonly turnId:string;readonly runId:string;readonly assistantDigest:string|null;readonly metrics:RunMetrics}
export interface TerminalMetadata {
 readonly turnId:string;
 readonly status:'failed'|'cancelled'|'unconfirmed';
 readonly at:string;
 readonly stage:'model'|'assistant-append'|'cancel';
 readonly code?:string;
}
export type MetadataState='recorded'|'missing'|'invalid'|'unavailable';
export interface ProjectedMessage {
 readonly commit:CommittedMessage;
 readonly metadata:MessageMetadata|null;
 readonly metadataState:MetadataState;
}
export interface CommittedTurn {
 readonly turnId:string|null;
 readonly status:'completed'|'failed'|'cancelled'|'unconfirmed'|'unknown'|'legacy';
 readonly user?:ProjectedMessage;
 readonly assistant?:ProjectedMessage;
 readonly terminal?:TerminalMetadata;
 readonly terminalState?:MetadataState;
 readonly metrics?:RunMetrics;
 readonly metricsState?:MetadataState;
}
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const DIGEST=/^[0-9a-f]{64}$/;
const ID=/^[a-zA-Z0-9._-]{1,128}$/;
const CODE=/^[a-z][a-z0-9-]{0,63}$/;
const UTC=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const uuid=(v:unknown):v is string=>typeof v==='string'&&UUID.test(v);
const digest=(v:unknown):v is string=>typeof v==='string'&&DIGEST.test(v);
const instant=(v:unknown):v is string=>typeof v==='string'&&UTC.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
function wellFormed(s:string):boolean{
 for(let i=0;i<s.length;i++){
  const c=s.charCodeAt(i);
  if(c>=0xd800&&c<=0xdbff){const n=s.charCodeAt(++i);if(!(n>=0xdc00&&n<=0xdfff))return false;}
  else if(c>=0xdc00&&c<=0xdfff)return false;
 }
 return true;
}
function boundedText(v:unknown,max:number):v is string{
 return typeof v==='string'&&v.length>0&&v.length<=max*2&&v.trim()===v&&Array.from(v).length<=max&&wellFormed(v)&&!/[\u0000-\u001f\u007f-\u009f]/.test(v);
}
/** Strict own enumerable data fields; no accessors, symbols or inherited values. */
function fields(v:unknown,keys:readonly string[]):Record<string,unknown>|null{
 if(!v||typeof v!=='object'||Array.isArray(v))return null;
 const proto=Object.getPrototypeOf(v);
 if(proto!==Object.prototype&&proto!==null)return null;
 if(Reflect.ownKeys(v).length!==keys.length)return null;
 const row:Record<string,unknown>=Object.create(null);
 for(const k of keys){const d=Object.getOwnPropertyDescriptor(v,k);if(!d||!('value' in d)||!d.enumerable)return null;row[k]=d.value;}
 return row;
}
function scopeOf(v:unknown):SessionScope|null{
 const r=fields(v,['projectDataId','sessionId']);
 return r&&uuid(r.projectDataId)&&uuid(r.sessionId)?{projectDataId:r.projectDataId,sessionId:r.sessionId}:null;
}
function commitOf(v:unknown):CommittedMessage|null{
 const r=fields(v,['digest','revision','message']);
 if(!r||!digest(r.digest)||typeof r.revision!=='number'||!Number.isInteger(r.revision)||r.revision<1||r.revision>MAX_SESSION_SEGMENTS)return null;
 const m=fields(r.message,['role','content']);
 if(!m||(m.role!=='user'&&m.role!=='assistant')||typeof m.content!=='string'||!m.content||m.content.length>MAX_SESSION_MESSAGE_BYTES||!wellFormed(m.content)||Buffer.byteLength(m.content,'utf8')>MAX_SESSION_MESSAGE_BYTES)return null;
 return Object.freeze({digest:r.digest,revision:r.revision,message:Object.freeze({role:m.role,content:m.content})});
}
function modelOf(v:unknown):TurnModelSnapshot|null{
 const r=fields(v,['profileId','label','wireModel']);
 if(!r||typeof r.profileId!=='string'||!ID.test(r.profileId)||!boundedText(r.label,128)||!boundedText(r.wireModel,256))return null;
 return Object.freeze({profileId:r.profileId,label:r.label,wireModel:r.wireModel});
}
function messageOf(v:unknown,c:CommittedMessage):MessageMetadata|null{
 const common=['turnId','role','model','at','chars'];
 const r=fields(v,[...common,c.message.role==='user'?'displayName':'userDigest']);
 if(!r||r.role!==c.message.role||!uuid(r.turnId)||!instant(r.at)||r.chars!==Array.from(c.message.content).length)return null;
 const model=modelOf(r.model);if(!model)return null;
 const b={turnId:r.turnId,model,at:r.at,chars:r.chars as number};
 if(r.role==='user')return boundedText(r.displayName,64)?Object.freeze({...b,role:'user',displayName:r.displayName}):null;
 return digest(r.userDigest)&&r.userDigest!==c.digest?Object.freeze({...b,role:'assistant',userDigest:r.userDigest}):null;
}
function terminalOf(v:unknown,c:CommittedMessage):TerminalMetadata|null{
 if(c.message.role!=='user')return null;
 const k=['turnId','status','at','stage'];
 const r=fields(v,k)??fields(v,[...k,'code']);
 if(!r||!uuid(r.turnId)||!instant(r.at)||(r.status!=='failed'&&r.status!=='cancelled'&&r.status!=='unconfirmed')||(r.stage!=='model'&&r.stage!=='assistant-append'&&r.stage!=='cancel'))return null;
 if(r.status==='cancelled'&&r.stage!=='cancel'||r.status!=='cancelled'&&r.stage==='cancel'||r.status==='unconfirmed'&&r.stage!=='assistant-append')return null;
 if(Object.hasOwn(r,'code')&&(typeof r.code!=='string'||!CODE.test(r.code)))return null;
 return Object.freeze({turnId:r.turnId,status:r.status,at:r.at,stage:r.stage,...(typeof r.code==='string'?{code:r.code}:{})});
}
function envelope(scope:SessionScope,c:CommittedMessage,metadata:MessageMetadata|TerminalMetadata|StoredRunMetrics,kind:'message'|'terminal'|'metrics'):string|null{
 const raw=JSON.stringify({version:1,kind,projectDataId:scope.projectDataId,sessionId:scope.sessionId,digest:c.digest,revision:c.revision,metadata});
 return Buffer.byteLength(raw,'utf8')<=MAX_TURN_METADATA_BYTES?raw:null;
}
function parseEnvelope(scope:SessionScope,c:CommittedMessage,raw:unknown,kind:'message'|'terminal'|'metrics'):Record<string,unknown>|null{
 if(typeof raw!=='string'||!raw||raw.length>MAX_TURN_METADATA_BYTES||!wellFormed(raw)||Buffer.byteLength(raw,'utf8')>MAX_TURN_METADATA_BYTES)return null;
 const r=fields(JSON.parse(raw),['version','kind','projectDataId','sessionId','digest','revision','metadata']);
 return r&&r.version===1&&r.kind===kind&&r.projectDataId===scope.projectDataId&&r.sessionId===scope.sessionId&&r.digest===c.digest&&r.revision===c.revision?r:null;
}
export function messageMetadataName(d:string):string|null{return digest(d)?'turn-message-'+d+'.json':null;}
export function terminalMetadataName(d:string):string|null{return digest(d)?'turn-end-'+d+'.json':null;}
export function encodeMessageMetadata(scope:SessionScope,c:CommittedMessage,value:unknown):string|null{
 try{const s=scopeOf(scope),m=commitOf(c);if(!s||!m)return null;const v=messageOf(value,m);return v?envelope(s,m,v,'message'):null;}catch{return null;}
}
export function decodeMessageMetadata(scope:SessionScope,c:CommittedMessage,raw:string):MessageMetadata|null{
 try{const s=scopeOf(scope),m=commitOf(c);if(!s||!m)return null;const r=parseEnvelope(s,m,raw,'message');if(!r)return null;const v=messageOf(r.metadata,m);return v&&envelope(s,m,v,'message')===raw?v:null;}catch{return null;}
}
export function encodeTerminalMetadata(scope:SessionScope,c:CommittedMessage,value:unknown):string|null{
 try{const s=scopeOf(scope),m=commitOf(c);if(!s||!m)return null;const v=terminalOf(value,m);return v?envelope(s,m,v,'terminal'):null;}catch{return null;}
}
export function decodeTerminalMetadata(scope:SessionScope,c:CommittedMessage,raw:string):TerminalMetadata|null{
 try{const s=scopeOf(scope),m=commitOf(c);if(!s||!m)return null;const r=parseEnvelope(s,m,raw,'terminal');if(!r)return null;const v=terminalOf(r.metadata,m);return v&&envelope(s,m,v,'terminal')===raw?v:null;}catch{return null;}
}
function runMetricsOf(v:unknown,c:CommittedMessage):StoredRunMetrics|null{
 if(c.message.role!=='user')return null;
 const r=fields(v,['turnId','runId','assistantDigest','metrics']);
 if(!r||!uuid(r.turnId)||!uuid(r.runId)||!(r.assistantDigest===null||digest(r.assistantDigest)))return null;
 const metrics=parseRunMetrics(r.metrics);if(!metrics)return null;
 return Object.freeze({turnId:r.turnId,runId:r.runId,assistantDigest:r.assistantDigest as string|null,metrics});
}
export function runMetricsName(d:string):string|null{return digest(d)?'turn-metrics-'+d+'.json':null;}
export function encodeRunMetricsMetadata(scope:SessionScope,c:CommittedMessage,value:unknown):string|null{
 try{const s=scopeOf(scope),m=commitOf(c);if(!s||!m||m.message.role!=='user')return null;const v=runMetricsOf(value,m);return v?envelope(s,m,v,'metrics'):null;}catch{return null;}
}
export function decodeRunMetricsMetadata(scope:SessionScope,c:CommittedMessage,raw:string):StoredRunMetrics|null{
 try{const s=scopeOf(scope),m=commitOf(c);if(!s||!m||m.message.role!=='user')return null;const r=parseEnvelope(s,m,raw,'metrics');if(!r)return null;const v=runMetricsOf(r.metadata,m);return v&&envelope(s,m,v,'metrics')===raw?v:null;}catch{return null;}
}
function readAttachment<T>(name:string,read:(name:string)=>string|null,decode:(raw:string)=>T|null):{value:T|null;state:MetadataState}{
 try{
  const raw=read(name);
  if(raw===null)return {value:null,state:'missing'};
  const value=decode(raw);
  return value?{value,state:'recorded'}:{value:null,state:'invalid'};
 }catch{return {value:null,state:'unavailable'};}
}
function sameModel(a:TurnModelSnapshot,b:TurnModelSnapshot):boolean{
 return a.profileId===b.profileId&&a.label===b.label&&a.wireModel===b.wireModel;
}
/**
 * Requires an ordered, validated complete V1 chain. Reject invalid caller input
 * before reading attachments; never use attachment enumeration to create history.
 * Missing/invalid/unavailable metadata is distinct from an invalid V1 chain.
 */
export function projectCommittedTurns(scope:SessionScope,commits:readonly CommittedMessage[],read:(name:string)=>string|null):readonly CommittedTurn[]{
 const s=scopeOf(scope);
 if(!s||!Array.isArray(commits)||commits.length>MAX_SESSION_SEGMENTS||typeof read!=='function')throw Error('invalid committed chain');
 const verified:CommittedMessage[]=[],seen=new Set<string>();
 for(let i=0;i<commits.length;i++){
  const c=commitOf(commits[i]);if(!c||c.revision!==i+1||seen.has(c.digest))throw Error('invalid committed chain');
  verified.push(c);seen.add(c.digest);
 }
 const rows=verified.map(c=>{
  const r=readAttachment(messageMetadataName(c.digest)!,read,raw=>decodeMessageMetadata(s,c,raw));
  return Object.freeze({commit:c,metadata:r.value,metadataState:r.state});
 });
 // Duplicate user turn identities are ambiguous; preserve all content but do
 // not group or attribute a terminal to any duplicated identity.
 const counts=new Map<string,number>();
 for(const row of rows){const m=row.metadata;if(m?.role==='user')counts.set(m.turnId,(counts.get(m.turnId)??0)+1);}
 const out:CommittedTurn[]=[];
 for(let i=0;i<rows.length;i++){
  const row=rows[i],m=row.metadata;
  if(row.commit.message.role==='assistant'){
   out.push(Object.freeze({turnId:m?.turnId??null,status:m||row.metadataState!=='missing'?'unknown':'legacy',assistant:row}));
   continue;
  }
  if(m?.role!=='user'){
   out.push(Object.freeze({turnId:null,status:row.metadataState==='missing'?'legacy':'unknown',user:row}));
   continue;
  }
  if(counts.get(m.turnId)!==1){
   out.push(Object.freeze({turnId:m.turnId,status:'unknown',user:row}));
   continue;
  }
  const t=readAttachment(terminalMetadataName(row.commit.digest)!,read,raw=>decodeTerminalMetadata(s,row.commit,raw));
  const terminal=t.value?.turnId===m.turnId?t.value:null;
  const terminalState=t.value&&!terminal?'invalid':t.state;
  const next=rows[i+1],a=next?.metadata;
  if(a?.role==='assistant'&&a.turnId===m.turnId&&a.userDigest===row.commit.digest&&sameModel(a.model,m.model)&&next.commit.revision===row.commit.revision+1){
   const metric=readAttachment(runMetricsName(row.commit.digest)!,read,raw=>decodeRunMetricsMetadata(s,row.commit,raw));
   const valid=metric.value?.turnId===m.turnId&&metric.value.assistantDigest===next.commit.digest?metric.value:null;
   out.push(Object.freeze({turnId:m.turnId,status:'completed',user:row,assistant:next,terminalState,...(valid?{metrics:valid.metrics}:metric.state!=='missing'?{metricsState:metric.state==='recorded'?'invalid':metric.state}:{})}));
   i++;
  }else{
   const metric=terminal?readAttachment(runMetricsName(row.commit.digest)!,read,raw=>decodeRunMetricsMetadata(s,row.commit,raw)):null;
   const valid=metric?.value?.turnId===m.turnId&&metric.value.assistantDigest===null?metric.value:null;
   out.push(Object.freeze({turnId:m.turnId,status:terminal?.status??'unknown',user:row,terminalState,...(terminal?{terminal}:{}),...(valid?{metrics:valid.metrics}:metric&&metric.state!=='missing'?{metricsState:metric.state==='recorded'?'invalid':metric.state}:{})}));
  }
 }
 return Object.freeze(out);
}
