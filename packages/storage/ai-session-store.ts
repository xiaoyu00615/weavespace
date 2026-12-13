/**
 * Internal AI session slot store. The caller MUST supply an already owned,
 * pinned session directory, trusted native port and current authority guard.
 * Not a grant, owner initializer, Host route, or public plugin API.
 */
import { createHash, randomUUID } from 'node:crypto';
import { TextDecoder } from 'node:util';
import {parseRunMetrics,type RunMetrics} from '../contracts/ai-run-metrics.ts';
import {MAX_TITLE_REVISIONS,MAX_TITLE_RECORD_BYTES,titleSlotName,titleScope,parseTitleRename,encodeSessionTitle,decodeSessionTitle,type TitleRecord,type TitleRenameRequest} from './ai-session-title.ts';
import { MAX_SESSION_SEGMENT_BYTES, MAX_SESSION_SEGMENTS, recoverSession,
  planSessionAppend, type SessionScope, type SessionAppendRequest,
  type SessionRecovery } from './ai-session-transaction.ts';
import { MAX_TURN_METADATA_BYTES, messageMetadataName, terminalMetadataName, encodeMessageMetadata, decodeMessageMetadata, encodeTerminalMetadata, decodeTerminalMetadata, encodeRunMetricsMetadata, decodeRunMetricsMetadata, runMetricsName, projectCommittedTurns, type StoredRunMetrics, type CommittedMessage, type CommittedTurn, type MessageMetadata, type TerminalMetadata } from './ai-turn-metadata.ts';

import {prepareImages,imageDigest,matchesImageSignature,chunkName,IMAGE_CHUNK_BYTES,type ImageInput,type PreparedImage,type ImageReference,validateDecodedImages,type ImageDecoder} from './ai-image-attachment.ts';

import {planImageBudget,IMAGE_BUDGET_RECORD_BYTES} from './ai-image-write-budget.ts';

export interface SessionNativePort {
  /** Host platform decoder; absence fails closed for images only. */
  validateImage?:ImageDecoder;
  readFile(parent:unknown,name:string,maxBytes:number):Buffer;
  createFile(parent:unknown,name:string,bytes:Buffer):unknown;
  publishNoReplace(parent:unknown,stage:unknown,name:string):boolean;
  discardStagedFile(stage:unknown):boolean;
  close(stage:unknown):boolean;
}
export type SessionStoreContext = {
  readonly port:SessionNativePort;
  readonly parent:unknown;
  readonly scope:SessionScope;
  /** Trusted synchronous guard: current ownership, project grant and operation admission. */
  readonly authorized:(operation:'read'|'append')=>boolean;
};
type Failure = {readonly status:'conflict'|'unavailable'|'invalid'|'unknown'};
export type SessionStoreAppend = Failure |
  {readonly status:'committed'|'duplicate';readonly digest:string;readonly revision:number};
type Snapshot = {readonly status:'ready';readonly head:string|null;readonly fragments:Map<string,string>;
  readonly recovery:Extract<SessionRecovery,{status:'ready'}>};
const slot=(revision:number)=>'commit-'+String(revision).padStart(6,'0')+'.json';
const hash=(b:Buffer)=>createHash('sha256').update(b).digest('hex');
const code=(e:unknown)=>(e as {code?:string}|null)?.code;
const fail=(status:Failure['status']):Failure=>Object.freeze({status});
const utf8=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
function admitted(c:SessionStoreContext,op:'read'|'append'):boolean{
  try{return c.authorized(op)===true;}catch{return false;}
}
function snapshot(c:SessionStoreContext,op:'read'|'append'):Snapshot|Failure{
  if(!admitted(c,op))return fail('unavailable');
  // Validate scope even for an empty directory.
  if(recoverSession(c.scope,null,()=>null).status!=='ready')return fail('invalid');
  const fragments=new Map<string,string>();
  let head:string|null=null, gap=false, count=0;
  // Fixed bounded names: no user path, no listing or orphan adoption.
  // Scan the whole bounded slot namespace (plus overflow guard) so a hole
  // never appears as a clean truncation. A concurrent append may cause a
  // conservative conflict/unavailable result; it cannot overwrite a slot.
  for(let revision=1;revision<=MAX_SESSION_SEGMENTS+1;revision++){
    if(!admitted(c,op))return fail('unavailable');
    let bytes:Buffer;
    try{bytes=c.port.readFile(c.parent,slot(revision),MAX_SESSION_SEGMENT_BYTES);}
    catch(e){if(code(e)==='ENOENT'){gap=true;continue;}return fail('unavailable');}
    if(gap||revision>MAX_SESSION_SEGMENTS||!Buffer.isBuffer(bytes)||
       bytes.length===0||bytes.length>MAX_SESSION_SEGMENT_BYTES)return fail('conflict');
    let raw:string;
    try{
      raw=utf8.decode(bytes);
      const row=JSON.parse(raw);
      if(row===null||typeof row!=='object'||row.revision!==revision||row.parent!==head)return fail('conflict');
    }catch{return fail('conflict');}
    const digest=hash(bytes);
    if(fragments.has(digest))return fail('conflict');
    fragments.set(digest,raw);head=digest;count++;
  }
  const recovery=recoverSession(c.scope,head,d=>fragments.get(d)??null);
  if(recovery.status!=='ready')return recovery;
  if(recovery.revision!==count)return fail('conflict');
  if(!admitted(c,op))return fail('unavailable');
  return {status:'ready',head,fragments,recovery};
}
export function readStoredSession(c:SessionStoreContext):SessionRecovery{
  const s=snapshot(c,'read');
  if(s.status==='ready')return s.recovery;
  return {status:s.status==='unknown'?'unavailable':s.status};
}
export function appendStoredSession(c:SessionStoreContext,request:SessionAppendRequest):SessionStoreAppend{
  if(!admitted(c,'append'))return fail('unavailable');
  if(request?.message&&Object.hasOwn(request.message,'images'))return fail('invalid');
  const s=snapshot(c,'append');
  if(s.status!=='ready')return s;
  const plan=planSessionAppend(c.scope,s.head,d=>s.fragments.get(d)??null,request);
  if(plan.status==='duplicate'){
    return admitted(c,'append')?plan:fail('unavailable');
  }
  if(plan.status!=='prepared')return plan;
  const published=publishBytes(c,slot(plan.revision),Buffer.from(plan.segment,'utf8'),MAX_SESSION_SEGMENT_BYTES);
  return published.status==='published'?Object.freeze({status:'committed',digest:plan.digest,revision:plan.revision}):published;
}
/** Existing publication protocol, shared with deterministic metadata files. */
type Published={readonly status:'published'}|Failure;
function publishBytes(c:SessionStoreContext,name:string,bytes:Buffer,maxBytes:number):Published{
  if(!admitted(c,'append'))return fail('unavailable');
  let stage:unknown;
  let staged=false,attempted=false,accepted=false,closed=false;
  try{
    stage=c.port.createFile(c.parent,'stage-'+randomUUID()+'.tmp',bytes);
    staged=true;
    if(!admitted(c,'append'))return fail('unavailable');
    attempted=true;
    // Fixed revision slot is the CAS: never overwrite, never retry on uncertainty.
    if(c.port.publishNoReplace(c.parent,stage,name)!==true)return fail('unknown');
    accepted=true;
    if(c.port.close(stage)!==true)return fail('unknown');
    closed=true;
    if(!admitted(c,'append'))return fail('unknown');
    const actual=c.port.readFile(c.parent,name,maxBytes);
    if(!Buffer.isBuffer(actual)||!actual.equals(bytes)||!admitted(c,'append'))return fail('unknown');
    return Object.freeze({status:'published'});
  }catch(e){
    if(attempted)return fail(!accepted&&code(e)==='EEXIST'?'conflict':'unknown');
    return fail('unavailable');
  }finally{
    if(staged&&!closed){
      // A failed/uncertain publication is never cleaned up by name or discarded.
      if(!attempted){try{c.port.discardStagedFile(stage);}catch{/* preserve uncertain stage */}}
      try{c.port.close(stage);}catch{/* no second mutation */ }
    }
  }
}


/** Extended read/write port; old V1 API remains unchanged. */
export type StoredTurns = {readonly status:'ready';readonly revision:number;readonly head:string|null;readonly turns:readonly CommittedTurn[]} | Failure;
export type TerminalWrite = {readonly status:'committed'|'duplicate'}|Failure;
export type RunMetricsWrite = {readonly status:'committed'|'duplicate'}|Failure;
function committed(s:Snapshot):readonly CommittedMessage[]{
 // snapshot validates revision, parent, hash, canonical bytes and complete
 // recovered history before returning. Map insertion order is slot order.
 return Object.freeze([...s.fragments.keys()].map((digest,i)=>Object.freeze({digest,revision:i+1,message:s.recovery.messages[i]})));
}
function attachment(c:SessionStoreContext,name:string,op:'read'|'append'):Buffer|null{
 if(!admitted(c,op))throw Error('authority unavailable');
 let value:Buffer;
 try{value=c.port.readFile(c.parent,name,MAX_TURN_METADATA_BYTES);}
 catch(e){if(code(e)==='ENOENT'){if(!admitted(c,op))throw Error('authority unavailable');return null;}throw e;}
 if(!admitted(c,op)||!Buffer.isBuffer(value)||value.length>MAX_TURN_METADATA_BYTES)throw Error('metadata unavailable');
 return value;
}
function readMetadata(c:SessionStoreContext,commit:CommittedMessage):MessageMetadata|null{
 const b=attachment(c,messageMetadataName(commit.digest)!,'append');
 return b===null?null:decodeMessageMetadata(c.scope,commit,utf8.decode(b));
}
function sameModel(a:MessageMetadata,b:MessageMetadata):boolean{
 return a.model.profileId===b.model.profileId&&a.model.label===b.model.label&&a.model.wireModel===b.model.wireModel;
}
/** Exact existing bytes permit an explicit identical retry; never overwrite,
 *  auto-retry a publication, or repair a foreign/conflicting file. */
function ensureAttachment(c:SessionStoreContext,name:string,raw:string):Published|{readonly status:'duplicate'}{
 let existing:Buffer|null;
 try{existing=attachment(c,name,'append');}catch{return fail('unavailable');}
 const bytes=Buffer.from(raw,'utf8');
 if(existing!==null)return existing.equals(bytes)&&admitted(c,'append')?{status:'duplicate'}:fail('conflict');
 return publishBytes(c,name,bytes,MAX_TURN_METADATA_BYTES);
}
export function readStoredTurns(c:SessionStoreContext):StoredTurns{
 const s=snapshot(c,'read');
 if(s.status!=='ready')return s;
 // Authority failure is sticky within this read, even if a later check
 // happens to succeed; do not return any content after revocation.
 let denied=false;
 const checked=():boolean=>{if(denied||!admitted(c,'read')){denied=true;return false;}return true;};
 try{
  const turns=projectCommittedTurns(c.scope,committed(s),name=>{
   if(!checked())throw Error('authority unavailable');
   try{const b=attachment({...c,authorized:checked},name,'read');return b===null?null:utf8.decode(b);}
   finally{if(!checked())throw Error('authority unavailable');}
  });
  if(!checked())return fail('unavailable');
  return Object.freeze({status:'ready',revision:s.recovery.revision,head:s.head,turns});
 }catch{return fail('unavailable');}
}
/** Explicit image append entry; caller is trusted Host, not renderer. */
export function appendStoredImageTurn(c:SessionStoreContext,request:SessionAppendRequest,metadata:MessageMetadata,images:readonly ImageInput[]):SessionStoreAppend{
 if(!admitted(c,'append'))return fail('unavailable');
 if(request?.message?.role!=='user'||Object.hasOwn(request.message,'images'))return fail('invalid');
 const prepared=prepareImages(images);
 if(!prepared)return fail('invalid');
 const decoded=validateDecodedImages(prepared,c.port.validateImage?.bind(c.port));
 if(!admitted(c,'append'))return fail('unavailable');
 if(decoded!=='ready')return fail(decoded);
 const enriched={...request,message:{...request.message,images:prepared.map(x=>x.reference)}};
 return appendTurn(c,enriched,metadata,prepared);
}
export function appendStoredTurnMessage(c:SessionStoreContext,request:SessionAppendRequest,metadata:MessageMetadata):SessionStoreAppend{
 if(!admitted(c,'append'))return fail('unavailable');
 if(request?.message&&Object.hasOwn(request.message,'images'))return fail('invalid');
 return appendTurn(c,request,metadata);
}
function appendTurn(c:SessionStoreContext,request:SessionAppendRequest,metadata:MessageMetadata,images?:readonly PreparedImage[]):SessionStoreAppend{
 const s=snapshot(c,'append');
 if(s.status!=='ready')return s;
 const plan=planSessionAppend(c.scope,s.head,d=>s.fragments.get(d)??null,request);
 if(plan.status!=='prepared'&&plan.status!=='duplicate')return plan;
 const rows=committed(s);
 // For prepared plans use the canonical message, not a second evaluation of
 // caller properties; for duplicate plans use the actual recovered message.
 const commit:CommittedMessage=plan.status==='duplicate'?rows[plan.revision-1]:
  {digest:plan.digest,revision:plan.revision,message:JSON.parse(plan.segment).message};
 const raw=encodeMessageMetadata(c.scope,commit,metadata);
 if(raw===null)return fail('invalid');
 const normalized=decodeMessageMetadata(c.scope,commit,raw);
 if(!normalized)return fail('invalid');
 const name=messageMetadataName(commit.digest)!;
 try{
  if(plan.status==='duplicate'){
   // Never retrofit a previously committed legacy message with new facts.
   const b=attachment(c,name,'append');
   if(b===null||!b.equals(Buffer.from(raw,'utf8'))||!admitted(c,'append'))return fail('conflict');
   if(images){for(const image of images){const r=readImage(c,image.reference,'append');if(r.status!=='ready')return fail(r.status==='missing'?'conflict':r.status);if(!r.data.equals(image.data))return fail('conflict');}}
   return admitted(c,'append')?plan:fail('unavailable');
  }
  if(normalized.role==='assistant'){
   const prior=rows[rows.length-1];
   if(!prior||prior.digest!==normalized.userDigest||prior.message.role!=='user')return fail('conflict');
   const m=readMetadata(c,prior);
   if(m?.role!=='user'||m.turnId!==normalized.turnId||!sameModel(m,normalized))return fail('conflict');
  }else{
   for(const prior of rows){
    if(prior.message.role!=='user')continue;
    const m=readMetadata(c,prior);
    if(m?.role==='user'&&m.turnId===normalized.turnId)return fail('conflict');
   }
  }
 }catch{return fail('unavailable');}
 if(images){
  const reservation=reserveImageBudget(c,rows,plan.digest,images.reduce((n,image)=>n+image.reference.bytes,0));
  if(reservation.status!=='published')return reservation;
  for(const image of images){const result=publishImage(c,image);if(result.status!=='published')return result;}
 }
 const side=ensureAttachment(c,name,raw);
 if(side.status!=='published'&&side.status!=='duplicate')return side;
 // Attachment exists before the V1 CAS; a loser/crash can leave an orphan.
 // Readers only derive names from verified committed digest, never enumerate.
 if(!admitted(c,'append'))return fail('unavailable');
 const published=publishBytes(c,slot(plan.revision),Buffer.from(plan.segment,'utf8'),MAX_SESSION_SEGMENT_BYTES);
 return published.status==='published'?Object.freeze({status:'committed',digest:plan.digest,revision:plan.revision}):published;
}
export function writeStoredRunMetrics(c:SessionStoreContext,userDigest:string,turnId:string,runId:string,assistantDigest:string|null,metrics:RunMetrics):RunMetricsWrite{
 if(!/^[0-9a-f]{64}$/.test(userDigest)||!/^([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/.test(turnId)||!/^([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/.test(runId)||!(assistantDigest===null||/^[0-9a-f]{64}$/.test(assistantDigest))||!parseRunMetrics(metrics))return fail('invalid');
 const s=snapshot(c,'append');if(s.status!=='ready')return s;
 const rows=committed(s),user=rows.find(x=>x.digest===userDigest&&x.message.role==='user');
 if(!user)return fail('conflict');
 try{
  const metadata=readMetadata(c,user);if(metadata?.role!=='user'||metadata.turnId!==turnId)return fail('conflict');
  if(assistantDigest!==null){
   const next=rows[user.revision];
   if(!next||next.digest!==assistantDigest||next.message.role!=='assistant')return fail('conflict');
   const assistant=readMetadata(c,next);
   if(assistant?.role!=='assistant'||assistant.turnId!==turnId||assistant.userDigest!==userDigest||!sameModel(metadata,assistant))return fail('conflict');
  }else{
   const bytes=attachment(c,terminalMetadataName(userDigest)!,'append');
   const terminal=bytes?decodeTerminalMetadata(c.scope,user,utf8.decode(bytes)):null;
   if(!terminal||terminal.turnId!==turnId)return fail('conflict');
  }
 }catch{return fail('unavailable');}
 const raw=encodeRunMetricsMetadata(c.scope,user,{turnId,runId,assistantDigest,metrics});
 if(!raw)return fail('invalid');
 const published=ensureAttachment(c,runMetricsName(userDigest)!,raw);
 return published.status==='published'?Object.freeze({status:'committed'}):published;
}
export function writeStoredTurnTerminal(c:SessionStoreContext,userDigest:string,terminal:TerminalMetadata):TerminalWrite{
 if(terminalMetadataName(userDigest)===null)return fail('invalid');
 const s=snapshot(c,'append');
 if(s.status!=='ready')return s;
 const user=committed(s).find(x=>x.digest===userDigest&&x.message.role==='user');
 if(!user)return fail('conflict');
 const raw=encodeTerminalMetadata(c.scope,user,terminal);
 if(raw===null)return fail('invalid');
 try{
  const m=readMetadata(c,user);
  // Only an already committed attributed user can receive a terminal.
  const canonical=JSON.parse(raw).metadata as TerminalMetadata;
  if(m?.role!=='user'||m.turnId!==canonical.turnId)return fail('conflict');
 }catch{return fail('unavailable');}
 const published=ensureAttachment(c,terminalMetadataName(userDigest)!,raw);
 return published.status==='published'?{status:'committed'}:published;
}

/** Independent title journal. Same owned pin/publication authority, never scans body. */
export type StoredSessionTitle=Readonly<{status:'ready';revision:number;head:string|null;title:string|null}>|Failure;
export type SessionTitleRename=Readonly<{status:'committed'|'duplicate';revision:number;head:string;title:string}>|Failure|{readonly status:'limit'};
type TitleSnapshot={status:'ready';revision:number;head:string|null;title:string|null;latest:TitleRecord|null;mutations:Set<string>};
function stickyTitleContext(c:SessionStoreContext):SessionStoreContext{
 let denied=false;
 return {...c,authorized:op=>{if(denied||!admitted(c,op)){denied=true;return false;}return true;}};
}
function titleSnapshot(c:SessionStoreContext,op:'read'|'append'):TitleSnapshot|Failure{
 if(!admitted(c,op))return fail('unavailable');
 if(!titleScope(c.scope))return fail('invalid');
 let latest:TitleRecord|null=null,head:string|null=null,gap=false;
 const mutations=new Set<string>();
 for(let n=1;n<=MAX_TITLE_REVISIONS+1;n++){
  if(!admitted(c,op))return fail('unavailable');
  let bytes:Buffer;
  try{bytes=c.port.readFile(c.parent,titleSlotName(n)!,MAX_TITLE_RECORD_BYTES);}
  catch(e){if(!admitted(c,op))return fail('unavailable');if(code(e)==='ENOENT'){gap=true;continue;}return fail('unavailable');}
  if(!admitted(c,op))return fail('unavailable');
  if(gap||n>MAX_TITLE_REVISIONS||!Buffer.isBuffer(bytes)||!bytes.length||bytes.length>MAX_TITLE_RECORD_BYTES)return fail('conflict');
  let row:TitleRecord|null;
  try{row=decodeSessionTitle(c.scope,n,utf8.decode(bytes));}catch{return fail('conflict');}
  if(!row||row.parent!==head||mutations.has(row.mutationId))return fail('conflict');
  latest=row;head=hash(bytes);mutations.add(row.mutationId);
 }
 if(!admitted(c,op))return fail('unavailable');
 return {status:'ready',revision:latest?.revision??0,head,title:latest?.title??null,latest,mutations};
}
export function readStoredSessionTitle(context:SessionStoreContext):StoredSessionTitle{
 const c=stickyTitleContext(context),s=titleSnapshot(c,'read');
 return s.status==='ready'?Object.freeze({status:'ready',revision:s.revision,head:s.head,title:s.title}):s;
}
export function renameStoredSessionTitle(context:SessionStoreContext,input:TitleRenameRequest):SessionTitleRename{
 const c=stickyTitleContext(context);
 if(!admitted(c,'append'))return fail('unavailable');
 const r=parseTitleRename(input);if(!r)return fail('invalid');
 const s=titleSnapshot(c,'append');if(s.status!=='ready')return s;
 if(s.mutations.has(r.mutationId)){
  const latest=s.latest!;
  if(latest.mutationId===r.mutationId&&latest.title===r.title&&latest.revision===r.expectedRevision+1&&latest.parent===r.expectedHead)
   return admitted(c,'append')?Object.freeze({status:'duplicate',revision:latest.revision,head:s.head!,title:latest.title}):fail('unavailable');
  return fail('conflict');
 }
 if(s.revision!==r.expectedRevision||s.head!==r.expectedHead)return fail('conflict');
 if(s.revision>=MAX_TITLE_REVISIONS)return Object.freeze({status:'limit'});
 const revision=s.revision+1,raw=encodeSessionTitle(c.scope,{revision,parent:s.head,mutationId:r.mutationId,title:r.title});
 if(raw===null)return fail('invalid');
 const bytes=Buffer.from(raw,'utf8');
 const result=publishBytes(c,titleSlotName(revision)!,bytes,MAX_TITLE_RECORD_BYTES);
 return result.status==='published'?Object.freeze({status:'committed',revision,head:hash(bytes),title:r.title}):result;
}


// Binary objects remain in the pinned session namespace, never caller paths.
type ImageRead={readonly status:'ready';readonly reference:ImageReference;readonly data:Buffer}|
 {readonly status:'missing'|'conflict'|'unavailable'};
function readImage(c:SessionStoreContext,ref:ImageReference,op:'read'|'append'):ImageRead{
 if(!admitted(c,op))return {status:'unavailable'};
 const chunks:Buffer[]=[];
 try{
  for(let i=0,offset=0;offset<ref.bytes;i++,offset+=IMAGE_CHUNK_BYTES){
   if(!admitted(c,op))return {status:'unavailable'};
   const size=Math.min(IMAGE_CHUNK_BYTES,ref.bytes-offset);
   let b:Buffer;
   try{b=c.port.readFile(c.parent,chunkName(ref,i),size);}
   catch(e){return {status:!admitted(c,op)?'unavailable':code(e)==='ENOENT'?'missing':code(e)==='ERR_SIZE_LIMIT'?'conflict':'unavailable'};}
   if(!admitted(c,op))return {status:'unavailable'};
   if(!Buffer.isBuffer(b)||b.length!==size)return {status:'conflict'};
   chunks.push(Buffer.from(b));
  }
  const data=Buffer.concat(chunks,ref.bytes);
  if(imageDigest(data)!==ref.digest||!matchesImageSignature(ref.mimeType,data))return {status:'conflict'};
  return admitted(c,op)?{status:'ready',reference:ref,data}:{status:'unavailable'};
 }catch{return {status:'unavailable'};}
}
function publishImage(c:SessionStoreContext,image:PreparedImage):Published{
 const {reference:ref,data}=image;
 for(let i=0,offset=0;offset<data.length;i++,offset+=IMAGE_CHUNK_BYTES){
  if(!admitted(c,'append'))return fail('unavailable');
  const name=chunkName(ref,i),bytes=data.subarray(offset,offset+IMAGE_CHUNK_BYTES);
  let existing:Buffer|undefined;
  try{existing=c.port.readFile(c.parent,name,bytes.length);}
  catch(e){if(code(e)!=='ENOENT')return fail('unavailable');}
  if(!admitted(c,'append'))return fail('unavailable');
  if(existing!==undefined){if(!Buffer.isBuffer(existing)||!existing.equals(bytes))return fail('conflict');continue;}
  const result=publishBytes(c,name,bytes,IMAGE_CHUNK_BYTES);
  if(result.status!=='published')return result;
 }
 const confirmed=readImage(c,ref,'append');
 return confirmed.status==='ready'&&confirmed.data.equals(data)?{status:'published'}:fail(confirmed.status==='unavailable'?'unavailable':'conflict');
}
export type StoredTurnImages={readonly status:'ready';readonly images:readonly {readonly reference:ImageReference;readonly data:Buffer}[]}|{readonly status:'missing'|'conflict'|'unavailable'|'invalid'|'unknown'};
/** Resolve only a committed message revision, not an arbitrary digest or filename.
 * Missing/corrupt images are explicit errors; never return partial image sets. */
export function readStoredTurnImages(c:SessionStoreContext,revision:number):StoredTurnImages{
 if(!admitted(c,'read'))return fail('unavailable');
 if(!Number.isSafeInteger(revision)||revision<1||revision>MAX_SESSION_SEGMENTS)return fail('invalid');
 const s=snapshot(c,'read');if(s.status!=='ready')return s;
 const message=s.recovery.messages[revision-1];
 if(!message)return fail('invalid');
 const images=[];
 for(const ref of message.images??[]){
  const r=readImage(c,ref,'read');
  if(r.status!=='ready')return {status:r.status};
  images.push(Object.freeze({reference:r.reference,data:r.data}));
 }
 if(images.length){
  const decoded=validateDecodedImages(images,c.port.validateImage?.bind(c.port));
  if(!admitted(c,'read'))return fail('unavailable');
  if(decoded!=='ready')return fail(decoded==='invalid'?'conflict':'unavailable');
 }
 return admitted(c,'read')?Object.freeze({status:'ready',images:Object.freeze(images)}):fail('unavailable');
}

/** Reserve the worst-case binary bytes before any chunk is written.
 * Failed and uncertain writes remain charged; never enumerate or delete them.
 * Concurrent reservations use the same native no-replace slot CAS. */
function reserveImageBudget(c:SessionStoreContext,rows:readonly CommittedMessage[],digest:string,bytes:number):Published{
 let denied=false;
 const check=()=>{if(denied||!admitted(c,'append')){denied=true;return false;}return true;};
 const plan=planImageBudget(c.scope,rows,digest,bytes,name=>{
  if(!check())throw Error('authority unavailable');
  try{const b=c.port.readFile(c.parent,name,IMAGE_BUDGET_RECORD_BYTES);if(!check())throw Error('authority unavailable');return b;}
  catch(e){if(!check())throw Error('authority unavailable');if(code(e)==='ENOENT')return null;throw e;}
 });
 if(!check())return fail('unavailable');
 return plan.status==='prepared'?publishBytes(c,plan.name,plan.bytes,IMAGE_BUDGET_RECORD_BYTES):fail(plan.status);
}
