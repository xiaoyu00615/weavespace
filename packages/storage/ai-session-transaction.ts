/**
 * AI-F02: deterministic committed-chain recovery and append planning.
 * No filesystem, publication, authorization, provider runtime or model access.
 * A prepared plan is not a commit receipt. The caller must establish authority,
 * acquire a trusted head and bounded fragment reader, and separately perform CAS.
 */
import { createHash } from 'node:crypto';
import {parseImageReferences,type ImageReference} from './ai-image-attachment.ts';

export const MAX_SESSION_MESSAGE_BYTES = 64 * 1024;
export const MAX_SESSION_SEGMENT_BYTES = 400 * 1024;
export const MAX_SESSION_SEGMENTS = 512;
export interface SessionScope {
  readonly projectDataId:string;
  readonly sessionId:string;
}
export interface SessionMessage {
  readonly role:'user'|'assistant';
  readonly content:string;
  /** Only V2 image-bearing user segments have this field. */
  readonly images?:readonly ImageReference[];
}
export interface SessionAppendRequest {
  readonly mutationId:string;
  readonly expectedHead:string|null;
  readonly message:SessionMessage;
}
export type SessionFragmentReader = (digest:string)=>string|null;
type Failure = {readonly status:'conflict'|'unavailable'|'invalid'};
export type SessionRecovery =
  | {readonly status:'ready';readonly revision:number;readonly head:string|null;readonly messages:readonly SessionMessage[]}
  | Failure;
export type SessionAppendPlan =
  | {readonly status:'prepared';readonly expectedHead:string|null;readonly digest:string;readonly revision:number;readonly segment:string}
  | {readonly status:'duplicate';readonly digest:string;readonly revision:number}
  | Failure;
interface Segment {
  readonly version:1|2;
  readonly projectDataId:string;
  readonly sessionId:string;
  readonly revision:number;
  readonly parent:string|null;
  readonly mutationId:string;
  readonly message:SessionMessage;
}
type Committed = {readonly digest:string;readonly segment:Segment};
type Chain = {readonly status:'ready';readonly entries:readonly Committed[]}|Failure;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const DIGEST=/^[0-9a-f]{64}$/;
const failure=(status:Failure['status']):Failure=>Object.freeze({status});
const uuid=(v:unknown):v is string=>typeof v==='string'&&v.length===36&&UUID.test(v);
const validHead=(v:unknown):v is string|null=>v===null||(typeof v==='string'&&v.length===64&&DIGEST.test(v));
const hash=(raw:string)=>createHash('sha256').update(raw,'utf8').digest('hex');

/** Accept only plain data records, not accessors, class instances or extra fields. */
function fields(value:unknown,keys:readonly string[]):Record<string,unknown>|null{
  if(typeof value!=='object'||value===null||Array.isArray(value))return null;
  const proto=Object.getPrototypeOf(value);
  if(proto!==Object.prototype&&proto!==null)return null;
  const descriptors=Object.getOwnPropertyDescriptors(value);
  if(Reflect.ownKeys(descriptors).length!==keys.length)return null;
  const copy:Record<string,unknown>=Object.create(null);
  for(const key of keys){
    const d=Object.getOwnPropertyDescriptor(value,key);
    if(!d||!('value' in d)||!d.enumerable)return null;
    copy[key]=d.value;
  }
  return copy;
}
function scopeOf(value:unknown):SessionScope|null{
  const v=fields(value,['projectDataId','sessionId']);
  return v&&uuid(v.projectDataId)&&uuid(v.sessionId)?{projectDataId:v.projectDataId,sessionId:v.sessionId}:null;
}
function validUnicode(text:string):boolean{
  // Buffer would otherwise silently replace an unpaired UTF-16 surrogate.
  for(let i=0;i<text.length;i++){
    const code=text.charCodeAt(i);
    if(code>=0xd800&&code<=0xdbff){
      if(++i>=text.length)return false;
      const next=text.charCodeAt(i);
      if(next<0xdc00||next>0xdfff)return false;
    }else if(code>=0xdc00&&code<=0xdfff)return false;
  }
  return true;
}
export function parseSessionMessage(value:unknown):SessionMessage|null{
  const plain=fields(value,['role','content']);
  const v=plain??fields(value,['role','content','images']);
  if(!v||(v.role!=='user'&&v.role!=='assistant')||typeof v.content!=='string'||
    v.content.length>MAX_SESSION_MESSAGE_BYTES||
    !validUnicode(v.content)||Buffer.byteLength(v.content,'utf8')>MAX_SESSION_MESSAGE_BYTES)return null;
  if(plain)return v.content.length?Object.freeze({role:v.role,content:v.content}):null;
  const images=parseImageReferences(v.images);
  return v.role==='user'&&images?Object.freeze({role:v.role,content:v.content,images}):null;
}
function requestOf(value:unknown):SessionAppendRequest|null{
  const v=fields(value,['mutationId','expectedHead','message']);
  if(!v||!uuid(v.mutationId)||!validHead(v.expectedHead))return null;
  const message=parseSessionMessage(v.message);
  return message?{mutationId:v.mutationId,expectedHead:v.expectedHead,message}:null;
}
function canonical(scope:SessionScope,revision:number,parent:string|null,mutationId:string,message:SessionMessage):Segment{
  return {version:message.images?2:1,projectDataId:scope.projectDataId,sessionId:scope.sessionId,revision,parent,mutationId,message};
}
function decode(raw:unknown,digest:string,scope:SessionScope):Segment|null{
  // Both UTF-16 and UTF-8 bounds precede hashing/parsing; the actual I/O adapter
  // must separately limit bytes before allocating the string.
  if(typeof raw!=='string'||raw.length>MAX_SESSION_SEGMENT_BYTES||
     Buffer.byteLength(raw,'utf8')>MAX_SESSION_SEGMENT_BYTES||!validUnicode(raw)||hash(raw)!==digest)return null;
  try{
    const v=fields(JSON.parse(raw),['version','projectDataId','sessionId','revision','parent','mutationId','message']);
    if(!v||(v.version!==1&&v.version!==2)||v.projectDataId!==scope.projectDataId||v.sessionId!==scope.sessionId||
       typeof v.revision!=='number'||!Number.isInteger(v.revision)||v.revision<1||v.revision>MAX_SESSION_SEGMENTS||
       !validHead(v.parent)||!uuid(v.mutationId))return null;
    if((v.revision===1)!==(v.parent===null))return null;
    const message=parseSessionMessage(v.message);
    if(!message||(v.version===2)!==!!message.images)return null;
    const s=canonical(scope,v.revision,v.parent,v.mutationId,message);
    // Exact canonical bytes also reject duplicate keys, whitespace, reordered
    // properties, alternate escaping, and alternate numeric representations.
    return JSON.stringify(s)===raw?s:null;
  }catch{return null;}
}
function recoverChain(scope:SessionScope,head:string|null,read:SessionFragmentReader):Chain{
  let current=head;
  let expected:number|null=null;
  const entries:Committed[]=[];
  const digests=new Set<string>(),mutations=new Set<string>();
  while(current!==null){
    if(entries.length>=MAX_SESSION_SEGMENTS||digests.has(current))return failure('conflict');
    let raw:string|null;
    try{raw=read(current);}catch{return failure('unavailable');}
    const segment=decode(raw,current,scope);
    if(!segment||(expected!==null&&segment.revision!==expected)||mutations.has(segment.mutationId))return failure('conflict');
    digests.add(current);mutations.add(segment.mutationId);
    entries.push({digest:current,segment});
    expected=segment.revision-1;
    current=segment.parent;
  }
  if(expected!==null&&expected!==0)return failure('conflict');
  return {status:'ready',entries};
}
export function recoverSession(scope:SessionScope,head:string|null,read:SessionFragmentReader):SessionRecovery{
  let normalized:SessionScope|null;
  try{normalized=scopeOf(scope);}catch{return failure('invalid');}
  if(!normalized||!validHead(head)||typeof read!=='function')return failure('invalid');
  const chain=recoverChain(normalized,head,read);
  if(chain.status!=='ready')return chain;
  const messages=Object.freeze(chain.entries.map(e=>e.segment.message).reverse());
  return Object.freeze({status:'ready',revision:chain.entries.length,head,messages});
}
export function planSessionAppend(scope:SessionScope,head:string|null,read:SessionFragmentReader,request:SessionAppendRequest):SessionAppendPlan{
  let normalized:SessionScope|null,input:SessionAppendRequest|null;
  try{normalized=scopeOf(scope);input=requestOf(request);}catch{return failure('invalid');}
  if(!normalized||!input||!validHead(head)||typeof read!=='function')return failure('invalid');
  const chain=recoverChain(normalized,head,read);
  if(chain.status!=='ready')return chain;
  const previous=chain.entries.find(e=>e.segment.mutationId===input.mutationId);
  if(previous){
    const s=previous.segment;
    if(s.parent!==input.expectedHead||JSON.stringify(s.message)!==JSON.stringify(input.message))return failure('conflict');
    return Object.freeze({status:'duplicate',digest:previous.digest,revision:s.revision});
  }
  if(input.expectedHead!==head||chain.entries.length>=MAX_SESSION_SEGMENTS)return failure('conflict');
  const revision=chain.entries.length+1;
  const segment=JSON.stringify(canonical(normalized,revision,head,input.mutationId,input.message));
  if(Buffer.byteLength(segment,'utf8')>MAX_SESSION_SEGMENT_BYTES)return failure('invalid');
  return Object.freeze({status:'prepared',expectedHead:head,digest:hash(segment),revision,segment});
}
