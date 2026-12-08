/**
 * Internal journal for one already owned, pinned session directory.
 * Authority and file evidence come from Host, never from client data.
 * A durable intent must precede a file mutation. A missing result blocks
 * recovery rather than guessing whether the file operation committed.
 */
import {createHash,randomUUID} from 'node:crypto';
import {TextDecoder} from 'node:util';
import {createFileLineage,resolveFileLineage,advanceFileLineage,type FileLineage,type FileEvidence,type LineageEvent} from './ai-file-lineage.ts';
import type {SessionNativePort} from './ai-session-store.ts';

const LIMIT=256, BYTES=16384;
const utf8=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
const digest=(b:Buffer)=>createHash('sha256').update(b).digest('hex');
const bytes=(o:object)=>Buffer.from(JSON.stringify(o),'utf8');
const code=(e:unknown)=>(e as {code?:string}|null)?.code;
type Kind='save'|'move'|'detach';
type Failure={status:'invalid'|'conflict'|'unavailable'|'unknown'|'pending'};
type Ready={status:'ready';binding:FileLineage};
type Intent={version:1;index:number;previous:string;kind:Kind;rootToken:string;expectedRevision:number;before:FileEvidence};
type Ticket={index:number;intentDigest:string};
type State={status:'ready';binding:FileLineage;head:string;index:number;pending?:{intent:Intent;digest:string}};
export interface LineageJournalContext{
 readonly port:SessionNativePort;
 readonly parent:unknown;
 readonly projectDataId:string;
 readonly sessionId:string;
 readonly lineageId:string;
 readonly rootToken:string;
 readonly authorized:(op:'read'|'write')=>boolean;
}
const fail=(status:Failure['status']):Failure=>({status});
const allowed=(c:LineageJournalContext,op:'read'|'write')=>{try{return c.authorized(op)===true;}catch{return false;}};
const name=(index:number,type:'intent'|'result')=>'lineage-'+String(index).padStart(6,'0')+'-'+type+'.json';
const initialName='lineage-initial.json';
const inScope=(c:LineageJournalContext,b:FileLineage)=>b.projectDataId===c.projectDataId&&b.sessionId===c.sessionId&&b.lineageId===c.lineageId&&b.rootToken===c.rootToken;
function read(c:LineageJournalContext,n:string,op:'read'|'write'):Buffer|null{
 if(!allowed(c,op))throw new Error('denied');
 try{
  const b=c.port.readFile(c.parent,n,BYTES);
  if(!Buffer.isBuffer(b)||b.length===0||b.length>BYTES)throw new Error('invalid journal bytes');
  return b;
 }catch(e){if(code(e)==='ENOENT')return null;throw e;}
}
function parse(b:Buffer):unknown{
 const raw=utf8.decode(b),x:unknown=JSON.parse(raw);
 if(!x||typeof x!=='object'||Array.isArray(x)||JSON.stringify(x)!==raw)throw new Error('noncanonical journal');
 return x;
}
const kindOk=(k:unknown):k is Kind=>k==='save'||k==='move'||k==='detach';
function intentFor(b:FileLineage,kind:Kind,index:number,head:string):Intent{
 return {version:1,index,previous:head,kind,rootToken:b.rootToken,expectedRevision:b.revision,before:b.file};
}
function normalizeEvent(intent:Intent,event:LineageEvent):LineageEvent|null{
 if(!event||event.kind!==intent.kind||event.rootToken!==intent.rootToken||event.expectedRevision!==intent.expectedRevision||
   JSON.stringify(event.before)!==JSON.stringify(intent.before))return null;
 const base={rootToken:intent.rootToken,expectedRevision:intent.expectedRevision,before:intent.before};
 if(event.status==='unknown'||event.status==='rejected')return {...base,kind:intent.kind,status:event.status};
 if(event.kind==='detach'&&event.status==='confirmed')return {...base,kind:'detach',status:'confirmed'};
 // Store only the explicit bounded evidence fields, never extra payloads.
 if(event.kind==='save'&&event.status==='committed'||event.kind==='move'&&event.status==='confirmed'){
  const a=event.after;
  if(!a||typeof a.path!=='string'||a.path.length>4352||typeof a.identity!=='string'||a.identity.length>48||
     typeof a.birthtimeNs!=='string'||a.birthtimeNs.length>20)return null;
  const after={path:a.path,identity:a.identity,birthtimeNs:a.birthtimeNs};
  if(event.kind==='save'){
   if(typeof event.committedIdentity!=='string'||event.committedIdentity.length>48)return null;
   return {...base,kind:'save',status:'committed',committedIdentity:event.committedIdentity,after};
  }
  if(typeof event.targetPath!=='string'||event.targetPath.length>4352)return null;
  return {...base,kind:'move',status:'confirmed',targetPath:event.targetPath,after};
 }
 return null;
}
function scan(c:LineageJournalContext,op:'read'|'write'):State|Failure{
 try{
  const initial=read(c,initialName,op);
  if(!initial)return fail('unavailable');
  const start=createFileLineage(parse(initial));
  if(start.status!=='ready'||!inScope(c,start.binding)||!bytes(start.binding).equals(initial))return fail('conflict');
  let binding=start.binding,head=digest(initial),index=0,gap=false;
  let pending:State['pending'];
  // Scan all bounded slots, including overflow sentinel. Never ignore a hole.
  for(let i=1;i<=LIMIT+1;i++){
   const a=read(c,name(i,'intent'),op),z=read(c,name(i,'result'),op);
   if(!a&&!z){gap=true;continue;}
   if(gap||pending||!a||i>LIMIT||binding.state!=='active')return fail('conflict');
   const raw=parse(a) as Partial<Intent>;
   if(!kindOk(raw.kind))return fail('conflict');
   const intent=intentFor(binding,raw.kind,i,head);
   if(!bytes(intent).equals(a))return fail('conflict');
   const id=digest(a);index=i;
   if(!z){pending={intent,digest:id};continue;}
   const result=parse(z) as {intentDigest?:unknown;event?:LineageEvent};
   if(result.intentDigest!==id||!result.event)return fail('conflict');
   const event=normalizeEvent(intent,result.event);
   if(!event||!bytes({intentDigest:id,event}).equals(z))return fail('conflict');
   const next=advanceFileLineage(binding,event);
   if(next.status!=='ready'||!inScope(c,next.binding))return fail('conflict');
   binding=next.binding;head=digest(z);
  }
  if(!allowed(c,op))return fail('unavailable');
  return {status:'ready',binding,head,index,pending};
 }catch{return fail('unavailable');}
}
function publish(c:LineageJournalContext,n:string,b:Buffer):'committed'|'conflict'|'unknown'|'unavailable'{
 if(b.length>BYTES||!allowed(c,'write'))return 'unavailable';
 let stage:unknown,staged=false,attempted=false,closed=false,accepted=false;
 try{
  stage=c.port.createFile(c.parent,'lineage-stage-'+randomUUID()+'.tmp',b);staged=true;
  if(!allowed(c,'write'))return 'unavailable';
  attempted=true;
  if(c.port.publishNoReplace(c.parent,stage,n)!==true)return 'unknown';
  accepted=true;
  if(c.port.close(stage)!==true)return 'unknown';closed=true;
  if(!allowed(c,'write'))return 'unknown';
  const actual=read(c,n,'write');
  return actual?.equals(b)&&allowed(c,'write')?'committed':'unknown';
 }catch(e){return attempted?(!accepted&&code(e)==='EEXIST'?'conflict':'unknown'):'unavailable';}
 finally{
  if(staged&&!closed){
   if(!attempted){try{c.port.discardStagedFile(stage);}catch{/* retain uncertain stage */}}
   try{c.port.close(stage);}catch{/* no path cleanup */}
  }
 }
}
export function initializeLineageJournal(c:LineageJournalContext,value:unknown):Ready|Failure{
 if(!allowed(c,'write'))return fail('unavailable');
 const b=createFileLineage(value);
 if(b.status!=='ready'||!inScope(c,b.binding))return fail('invalid');
 // A missing initial record is not permission to adopt existing orphan slots.
 try{
  if(read(c,initialName,'write'))return fail('conflict');
  for(let i=1;i<=LIMIT+1;i++)if(read(c,name(i,'intent'),'write')||read(c,name(i,'result'),'write'))return fail('conflict');
 }catch{return fail('unavailable');}
 const p=publish(c,initialName,bytes(b.binding));
 return p==='committed'?{status:'ready',binding:b.binding}:fail(p);
}
export function readLineageJournal(c:LineageJournalContext):Ready|Failure{
 const s=scan(c,'read');if(s.status!=='ready')return s;
 return s.pending?fail('pending'):{status:'ready',binding:s.binding};
}
export function beginLineageMutation(c:LineageJournalContext,kind:Kind,expectedRevision:number,observed:FileEvidence):{status:'prepared';ticket:Ticket}|Failure{
 const s=scan(c,'write');if(s.status!=='ready')return s;
 if(s.pending)return fail('pending');
 if(!kindOk(kind)||s.index>=LIMIT||s.binding.revision!==expectedRevision||
    resolveFileLineage(s.binding,c,observed).status!=='ready')return fail('conflict');
 const intent=intentFor(s.binding,kind,s.index+1,s.head),b=bytes(intent);
 const p=publish(c,name(intent.index,'intent'),b);
 return p==='committed'?{status:'prepared',ticket:{index:intent.index,intentDigest:digest(b)}}:fail(p);
}
export function finishLineageMutation(c:LineageJournalContext,ticket:Ticket,event:LineageEvent):Ready|Failure{
 const s=scan(c,'write');if(s.status!=='ready')return s;
 if(!s.pending||!ticket||ticket.index!==s.pending.intent.index||ticket.intentDigest!==s.pending.digest)return fail('conflict');
 const e=normalizeEvent(s.pending.intent,event);
 if(!e)return fail('invalid');
 const next=advanceFileLineage(s.binding,e);if(next.status!=='ready')return next;
 const p=publish(c,name(ticket.index,'result'),bytes({intentDigest:ticket.intentDigest,event:e}));
 return p==='committed'?{status:'ready',binding:next.binding}:fail(p);
}
