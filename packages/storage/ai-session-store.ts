/**
 * Internal AI session slot store. The caller MUST supply an already owned,
 * pinned session directory, trusted native port and current authority guard.
 * Not a grant, owner initializer, Host route, or public plugin API.
 */
import { createHash, randomUUID } from 'node:crypto';
import { TextDecoder } from 'node:util';
import { MAX_SESSION_SEGMENT_BYTES, MAX_SESSION_SEGMENTS, recoverSession,
  planSessionAppend, type SessionScope, type SessionAppendRequest,
  type SessionRecovery } from './ai-session-transaction.ts';

export interface SessionNativePort {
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
  const s=snapshot(c,'append');
  if(s.status!=='ready')return s;
  const plan=planSessionAppend(c.scope,s.head,d=>s.fragments.get(d)??null,request);
  if(plan.status==='duplicate'){
    return admitted(c,'append')?plan:fail('unavailable');
  }
  if(plan.status!=='prepared')return plan;
  if(!admitted(c,'append'))return fail('unavailable');
  let stage:unknown;
  let staged=false,attempted=false,accepted=false,closed=false;
  try{
    const bytes=Buffer.from(plan.segment,'utf8');
    stage=c.port.createFile(c.parent,'stage-'+randomUUID()+'.tmp',bytes);
    staged=true;
    if(!admitted(c,'append'))return fail('unavailable');
    attempted=true;
    // Fixed revision slot is the CAS: never overwrite, never retry on uncertainty.
    if(c.port.publishNoReplace(c.parent,stage,slot(plan.revision))!==true)return fail('unknown');
    accepted=true;
    if(c.port.close(stage)!==true)return fail('unknown');
    closed=true;
    if(!admitted(c,'append'))return fail('unknown');
    const actual=c.port.readFile(c.parent,slot(plan.revision),MAX_SESSION_SEGMENT_BYTES);
    if(!Buffer.isBuffer(actual)||!actual.equals(bytes)||!admitted(c,'append'))return fail('unknown');
    return Object.freeze({status:'committed',digest:plan.digest,revision:plan.revision});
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
