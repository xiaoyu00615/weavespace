/** DIAG-CORE-03A1. Host-only immutable segment codec.
 * Integrity digest detects corruption, NOT authorship or authorization.
 * Only a verified owned storage port may read/write/delete segment files.
 * No paths, file operations, renderer intake, or legacy raw log migration here.
 */
import {createHash} from 'node:crypto';
import {DIAGNOSTIC_RETENTION,type DiagnosticEvent} from '../contracts/diagnostic-event.ts';
import {projectDiagnosticEvent} from './diagnostic-projection.ts';

// A stricter bound than 5 MiB, compatible with existing <=409600-byte
// native primitives without expanding AI storage limits.
export const DIAGNOSTIC_SEGMENT_BYTES=256*1024;
export const DIAGNOSTIC_SEGMENT_ROWS=1024;
export const DIAGNOSTIC_SEGMENT_COUNT=140;
const idPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const validId=(id:unknown):id is string=>typeof id==='string'&&idPattern.test(id);
const validRun=(id:unknown):id is string=>typeof id==='string'&&id.startsWith('run-')&&validId(id.slice(4));
export interface DiagnosticSegmentInfo {
 readonly id:string;
 readonly runId:string;
 readonly byteLength:number;
 readonly records:number;
 readonly oldestAt:number;
 readonly newestAt:number;
}
export interface DiagnosticHistorySegment {
 readonly info:DiagnosticSegmentInfo;
 readonly rows:readonly DiagnosticEvent[];
}
const digest=(b:Buffer|string)=>createHash('sha256').update(b).digest('hex');
const invalid=()=>new Error('Invalid diagnostic history segment');

/** Re-project historical DTOs and require exact recognized data fields.
 * This is not authorization: valid bytes can still be forged by a writer.
 * Reject rather than silently laundering foreign/shell/legacy records.
 */
function historicalRow(raw:unknown,runId:string,knownPluginIds:ReadonlySet<string>):DiagnosticEvent {
 if(!raw||typeof raw!=='object'||Array.isArray(raw)||![Object.prototype,null].includes(Object.getPrototypeOf(raw)))throw invalid();
 const descriptors=Object.getOwnPropertyDescriptors(raw);
 if(Object.getOwnPropertySymbols(raw).length||Object.keys(descriptors).length>16)throw invalid();
 const data:Record<string,unknown>=Object.create(null);
 for(const [key,d] of Object.entries(descriptors)){
  if(!d.enumerable||!Object.hasOwn(d,'value'))throw invalid();
  data[key]=d.value;
 }
 if(data.schemaVersion!==1||Object.hasOwn(data,'source')||data.runId!==runId||data.module==='shell')throw invalid();
 // Plugin lifecycle projection expects producer status rather than DTO result.
 const projected=projectDiagnosticEvent({...data,status:data.result},{runId,knownPluginIds});
 if(!projected||projected.module==='shell')throw invalid();
 const expected=Object.entries(projected);
 if(Object.keys(data).length!==expected.length||expected.some(([k,v])=>!Object.hasOwn(data,k)||!Object.is(data[k],v)))throw invalid();
 if(Buffer.byteLength(JSON.stringify(projected),'utf8')+1>DIAGNOSTIC_RETENTION.maxRecordBytes)throw invalid();
 return projected;
}
function header(id:string,runId:string,count:number,hash:string){
 return {schemaVersion:1,kind:'diagnostic-history-segment',id,runId,count,sha256:hash};
}
function summarize(id:string,runId:string,bytes:number,rows:readonly DiagnosticEvent[]):DiagnosticSegmentInfo {
 const ts=rows.map(row=>Date.parse(row.timestamp));
 return Object.freeze({id,runId,byteLength:bytes,records:rows.length,oldestAt:Math.min(...ts),newestAt:Math.max(...ts)});
}
export function diagnosticSegmentName(id:string):string {
 if(!validId(id))throw invalid();
 return 'diag-segment-'+id+'.jsonl';
}
export function encodeDiagnosticSegment(id:string,runId:string,rows:readonly DiagnosticEvent[],knownPluginIds:ReadonlySet<string>):Buffer {
 if(!validId(id)||!validRun(runId)||!Array.isArray(rows)||rows.length<1||rows.length>DIAGNOSTIC_SEGMENT_ROWS)throw invalid();
 const lines:string[]=[];let size=0;
 for(const row of rows){
  const line=JSON.stringify(historicalRow(row,runId,knownPluginIds))+'\n';
  size+=Buffer.byteLength(line,'utf8');
  if(size>DIAGNOSTIC_SEGMENT_BYTES)throw invalid();
  lines.push(line);
 }
 const body=lines.join('');
 const bytes=Buffer.from(JSON.stringify(header(id,runId,rows.length,digest(body)))+'\n'+body,'utf8');
 if(bytes.length>DIAGNOSTIC_SEGMENT_BYTES)throw invalid();
 return bytes;
}
export function decodeDiagnosticSegment(id:string,bytes:Buffer,knownPluginIds:ReadonlySet<string>):DiagnosticHistorySegment {
 if(!validId(id)||!Buffer.isBuffer(bytes)||bytes.length<1||bytes.length>DIAGNOSTIC_SEGMENT_BYTES)throw invalid();
 try{
  const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes),split=text.indexOf('\n');
  if(split<1||split>512||!text.endsWith('\n'))throw invalid();
  const first=text.slice(0,split),body=text.slice(split+1),h=JSON.parse(first);
  if(!h||!validRun(h.runId)||h.id!==id||!Number.isSafeInteger(h.count)||h.count<1||h.count>DIAGNOSTIC_SEGMENT_ROWS||h.sha256!==digest(body)||first!==JSON.stringify(header(id,h.runId,h.count,h.sha256)))throw invalid();
  const lines=body.slice(0,-1).split('\n');
  if(lines.length!==h.count)throw invalid();
  const rows=lines.map(line=>{
   if(Buffer.byteLength(line,'utf8')+1>DIAGNOSTIC_RETENTION.maxRecordBytes)throw invalid();
   const row=historicalRow(JSON.parse(line),h.runId,knownPluginIds);
   // Canonical serialization rejects duplicate keys, extra fields and ambiguity.
   if(JSON.stringify(row)!==line)throw invalid();
   return row;
  });
  return Object.freeze({info:summarize(id,h.runId,bytes.length,rows),rows:Object.freeze(rows)});
 }catch{throw invalid();}
}
export type DiagnosticRetentionPlan=
 | {readonly status:'ready';readonly remove:readonly string[];readonly bytesAfter:number;readonly countAfter:number}
 | {readonly status:'blocked';readonly reason:'inventory'|'clock'|'incoming'};
/** Pure planner over already verified, decoded segment metadata, not filenames.
 * Expire a whole segment if its oldest row exceeds the age ceiling.
 * Future timestamps block destructive decisions on an unconfirmed clock.
 * A segment cap bounds enumeration even when a workload emits tiny segments.
 */
export function planDiagnosticRetention(existing:readonly DiagnosticSegmentInfo[],incoming:DiagnosticSegmentInfo|null,now:number):DiagnosticRetentionPlan {
 const blocked=(reason:'inventory'|'clock'|'incoming'):DiagnosticRetentionPlan=>Object.freeze({status:'blocked',reason});
 if(!Number.isSafeInteger(now)||now<0)return blocked('clock');
 if(!Array.isArray(existing)||existing.length>DIAGNOSTIC_SEGMENT_COUNT)return blocked('inventory');
 const ids=new Set<string>();
 const valid=(x:DiagnosticSegmentInfo)=>!!x&&validId(x.id)&&validRun(x.runId)&&Number.isSafeInteger(x.byteLength)&&x.byteLength>0&&x.byteLength<=DIAGNOSTIC_SEGMENT_BYTES&&Number.isSafeInteger(x.records)&&x.records>0&&x.records<=DIAGNOSTIC_SEGMENT_ROWS&&Number.isSafeInteger(x.oldestAt)&&Number.isSafeInteger(x.newestAt)&&x.oldestAt>=0&&x.newestAt>=x.oldestAt;
 for(const x of existing){if(!valid(x)||ids.has(x.id))return blocked('inventory');ids.add(x.id);}
 if(incoming&&(!valid(incoming)||ids.has(incoming.id)))return blocked('incoming');
 if(existing.some(x=>x.newestAt>now)||incoming&&incoming.newestAt>now)return blocked('clock');
 const cutoff=now-DIAGNOSTIC_RETENTION.maxAgeDays*86400000;
 if(incoming&&incoming.oldestAt<cutoff)return blocked('incoming');
 const remove:string[]=[],keep:DiagnosticSegmentInfo[]=[];
 let bytes=incoming?.byteLength??0,count=incoming?1:0;
 const sorted=[...existing].sort((a,b)=>a.oldestAt-b.oldestAt||a.newestAt-b.newestAt||(a.id<b.id?-1:a.id>b.id?1:0));
 for(const x of sorted){if(x.oldestAt<cutoff)remove.push(x.id);else{keep.push(x);bytes+=x.byteLength;count++;}}
 for(const x of keep){
  if(bytes<=DIAGNOSTIC_RETENTION.maxTotalBytes&&count<=DIAGNOSTIC_SEGMENT_COUNT)break;
  remove.push(x.id);bytes-=x.byteLength;count--;
 }
 return Object.freeze({status:'ready',remove:Object.freeze(remove),bytesAfter:bytes,countAfter:count});
}
