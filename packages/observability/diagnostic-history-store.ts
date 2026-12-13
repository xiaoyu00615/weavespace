/** Bounded history controller. IO authority resides exclusively in the owned
 * native port; this layer cannot resolve paths or perform generic file IO. */
import {randomUUID,createHash} from 'node:crypto';
import {DIAGNOSTIC_RETENTION,type DiagnosticEvent} from '../contracts/diagnostic-event.ts';
import {decodeDiagnosticSegment,encodeDiagnosticSegment,diagnosticSegmentName,planDiagnosticRetention,DIAGNOSTIC_SEGMENT_BYTES,DIAGNOSTIC_SEGMENT_COUNT,type DiagnosticSegmentInfo} from './diagnostic-history-segment.ts';
export interface DiagnosticHistoryPort {
 list():readonly string[];
 read(name:string):{identity:string;bytes:Buffer};
 publish(id:string,bytes:Buffer):void;
 removeVerified(name:string,identity:string,bytes:Buffer):void;
 close():void;
}
const UUID='[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
const finalName=new RegExp('^diag-segment-('+UUID+')\\.jsonl$');
const stageName=new RegExp('^diag-stage-('+UUID+')\\.tmp$');
const hash=(b:Buffer)=>createHash('sha256').update(b).digest('hex');
const MAX_SEGMENTS=DIAGNOSTIC_SEGMENT_COUNT-1; // reserve space for marker
const MAX_QUEUE=DIAGNOSTIC_SEGMENT_BYTES-1024;
type Entry={name:string;identity:string;digest:string;info:DiagnosticSegmentInfo};
type Stage={name:string;identity:string;bytes:Buffer};
export function createDiagnosticHistory(port:DiagnosticHistoryPort,runId:string,knownPluginIds:ReadonlySet<string>,clock:()=>number=Date.now){
 let state:'ready'|'degraded'|'closed'='ready',queue:DiagnosticEvent[]=[],queuedBytes=0,dropped=0,written=0,segments=0;
 let verified:Entry[]=[];
 const fault=()=>{if(state==='ready'){state='degraded';dropped+=queue.length;queue=[];queuedBytes=0;verified=[];try{port.close();}catch{}}};
 function scan(){
  const names=port.list();
  if(names.length>DIAGNOSTIC_SEGMENT_COUNT||new Set(names).size!==names.length)throw Error('Invalid history inventory');
  const entries:Entry[]=[],stages:Stage[]=[];let bytes=512; // reserved owner marker
  const identities=new Set<string>();
  for(const name of names){
   const final=finalName.exec(name),stage=stageName.exec(name);
   if(!final&&!stage)throw Error('Unknown history entry');
   const x=port.read(name);
   if(!/^\d+:\d+:\d+$/.test(x.identity)||identities.has(x.identity)||!Buffer.isBuffer(x.bytes)||x.bytes.length>DIAGNOSTIC_SEGMENT_BYTES)throw Error('Unverified history entry');
   identities.add(x.identity);bytes+=x.bytes.length;
   if(bytes>DIAGNOSTIC_RETENTION.maxTotalBytes)throw Error('History capacity unconfirmed');
   if(final){const decoded=decodeDiagnosticSegment(final[1],x.bytes,knownPluginIds);entries.push({name,identity:x.identity,digest:hash(x.bytes),info:decoded.info});}
   else stages.push({name,identity:x.identity,bytes:x.bytes});
  }
  if(entries.length>MAX_SEGMENTS||stages.length>1)throw Error('History inventory limit');
  return {entries,stages};
 }
 function reconcile(incoming:{id:string;bytes:Buffer;info:DiagnosticSegmentInfo}|null){
  const {entries,stages}=scan();
  const plan=planDiagnosticRetention(entries.map(e=>e.info),incoming?.info??null,clock());
  if(plan.status!=='ready')throw Error('History retention unconfirmed');
  const remove=new Set(plan.remove);
  if(plan.countAfter>MAX_SEGMENTS){
   const oldest=entries.filter(e=>!remove.has(e.info.id)).sort((a,b)=>a.info.oldestAt-b.info.oldestAt||a.info.newestAt-b.info.newestAt||a.info.id.localeCompare(b.info.id))[0];
   if(!oldest)throw Error('History capacity unavailable');remove.add(oldest.info.id);
  }
  // No mutation until every inventory entry has been verified. Stages are
  // never exposed as published history, even if their bytes decode.
  for(const stage of stages)port.removeVerified(stage.name,stage.identity,stage.bytes);
  for(const e of entries.filter(e=>remove.has(e.info.id))){
   const current=port.read(e.name);
   if(current.identity!==e.identity||hash(current.bytes)!==e.digest)throw Error('History identity changed');
   port.removeVerified(e.name,e.identity,current.bytes);
  }
  const retained=entries.filter(e=>!remove.has(e.info.id));
  const total=512+retained.reduce((n,e)=>n+e.info.byteLength,0)+(incoming?.bytes.length??0);
  if(total>DIAGNOSTIC_RETENTION.maxTotalBytes||retained.length+(incoming?1:0)>MAX_SEGMENTS)throw Error('History capacity unavailable');
  if(incoming){
   port.publish(incoming.id,incoming.bytes);
   const confirmed=port.read(diagnosticSegmentName(incoming.id));
   if(!confirmed.bytes.equals(incoming.bytes))throw Error('History publication not confirmed');
   const decoded=decodeDiagnosticSegment(incoming.id,confirmed.bytes,knownPluginIds);
   retained.push({name:diagnosticSegmentName(incoming.id),identity:confirmed.identity,digest:hash(confirmed.bytes),info:decoded.info});
   written+=incoming.info.records;
  }
  verified=retained;segments=retained.length;
 }
 try{reconcile(null);}catch{fault();}
 function append(row:DiagnosticEvent){
  if(state!=='ready')return;
  try{
   // Exact per-row validation before admission, no raw/shell row persisted.
   const safe=decodeDiagnosticSegment('00000000-0000-4000-8000-000000000000',encodeDiagnosticSegment('00000000-0000-4000-8000-000000000000',runId,[row],knownPluginIds),knownPluginIds).rows[0];
   const size=Buffer.byteLength(JSON.stringify(safe),'utf8')+1;
   if(queue.length>=1024||queuedBytes+size>MAX_QUEUE){dropped++;return;}
   queue.push(safe);queuedBytes+=size;
  }catch{dropped++;}
 }
 function flush(){
  if(state!=='ready')return;
  try{
   if(queue.length===0){reconcile(null);return;}
   const id=randomUUID(),bytes=encodeDiagnosticSegment(id,runId,queue,knownPluginIds);
   const info=decodeDiagnosticSegment(id,bytes,knownPluginIds).info;
   reconcile({id,bytes,info});queue=[];queuedBytes=0;
  }catch{fault();}
 }
 // A read never reconciles, publishes, deletes, or reads a stage.
 // Use the last verified inventory; every selected file is revalidated.
 function catalog(){
  if(state!=='ready')return null;
  try{
   const names=port.list(),expected=new Set(verified.map(e=>e.name));
   if(names.length!==expected.size||new Set(names).size!==names.length||names.some(n=>!expected.has(n)))throw Error('History inventory changed');
   const now=clock();if(!Number.isSafeInteger(now)||now<0||verified.some(e=>e.info.newestAt>now))throw Error('History clock unconfirmed');
   const cutoff=now-DIAGNOSTIC_RETENTION.maxAgeDays*86400000;
   const visible=verified.filter(e=>e.info.oldestAt>=cutoff).sort((a,b)=>b.info.newestAt-a.info.newestAt||a.info.id.localeCompare(b.info.id));
   return Object.freeze({revision:hash(Buffer.from(JSON.stringify(visible.map(e=>[e.name,e.identity,e.digest])))),segments:Object.freeze(visible.map(e=>e.info))});
  }catch{fault();return null;}
 }
 function readSegment(id:string,revision:string){
  const view=catalog();if(!view||view.revision!==revision||!view.segments.some(e=>e.id===id))return null;
  try{
   const e=verified.find(e=>e.info.id===id)!;
   const x=port.read(e.name);
   if(x.identity!==e.identity||hash(x.bytes)!==e.digest)throw Error('History segment changed');
   return decodeDiagnosticSegment(id,x.bytes,knownPluginIds).rows;
  }catch{fault();return null;}
 }
 return Object.freeze({
  append,flush,reader:Object.freeze({catalog,readSegment}),
  health:()=>Object.freeze({state,queued:queue.length,dropped,written,segments}),
  close(){if(state==='ready'){flush();if(state==='ready'){state='closed';try{port.close();}catch{}}}}
 });
}
export type DiagnosticHistory=ReturnType<typeof createDiagnosticHistory>;
