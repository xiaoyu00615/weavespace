/** CORE-04A: bounded export of already-admitted UI rows. No IO, URL,
 * storage, tokens, query text or workspace identity. Revalidate every row
 * before serialization; never include partial output on rejection. */
import {DIAGNOSTIC_RETENTION,type DiagnosticEvent} from '../../../../packages/contracts/diagnostic-event.ts';
import {projectDiagnosticEvent} from '../../../../packages/observability/diagnostic-projection.ts';
export const DIAGNOSTIC_EXPORT_MAX_ROWS=1000;
export const DIAGNOSTIC_EXPORT_MAX_BYTES=2*1024*1024+4096;
export type ExportSource='live'|'history'|'shell';
export type ExportSnapshot={source:ExportSource;rows:readonly DiagnosticEvent[];partial:boolean};
export type DiagnosticExport={filename:string;json:string;count:number};
const encoder=new TextEncoder();
function dataObject(value:unknown):Record<string,unknown>|null{
 if(!value||typeof value!=='object'||Array.isArray(value)||![Object.prototype,null].includes(Object.getPrototypeOf(value)))return null;
 const out:Record<string,unknown>=Object.create(null);
 for(const key of Reflect.ownKeys(value)){
  if(typeof key!=='string')return null;
  const d=Object.getOwnPropertyDescriptor(value,key);
  if(!d||!d.enumerable||!Object.hasOwn(d,'value'))return null;
  out[key]=d.value;
 }
 return out;
}
export function buildDiagnosticExport(snapshot:ExportSnapshot,knownPluginIds:ReadonlySet<string>,now:Date=new Date()):DiagnosticExport|null{
 try{
  if(!['live','history','shell'].includes(snapshot.source)||typeof snapshot.partial!=='boolean'||!Array.isArray(snapshot.rows)||snapshot.rows.length<1||snapshot.rows.length>DIAGNOSTIC_EXPORT_MAX_ROWS)return null;
  if(!Number.isFinite(now.getTime()))return null;
  const exportedAt=now.toISOString(),records:DiagnosticEvent[]=[];
  let runId:string|undefined;
  for(const value of snapshot.rows){
   const raw=dataObject(value);
   if(!raw||typeof raw.runId!=='string'||(snapshot.source==='shell'?raw.source!=='shell'||!['shell','plugin'].includes(String(raw.module)):Object.hasOwn(raw,'source')||raw.module==='shell'))return null;
   if(snapshot.source!=='history'&&runId!==undefined&&runId!==raw.runId)return null;
   runId=raw.runId;
   const safe=projectDiagnosticEvent({...raw,status:raw.result},{runId,knownPluginIds,...(snapshot.source==='shell'?{source:'shell' as const}:{})});
   if(!safe||Object.keys(raw).length!==Object.keys(safe).length||Object.entries(safe).some(([k,v])=>!Object.hasOwn(raw,k)||!Object.is(raw[k],v)))return null;
   if(encoder.encode(JSON.stringify(safe)).length+1>DIAGNOSTIC_RETENTION.maxRecordBytes)return null;
   records.push(safe);
  }
  // Compact JSON, no user-provided file name, no CSV formula execution.
  const json=JSON.stringify({schemaVersion:1,kind:'weavespace-diagnostic-snapshot',source:snapshot.source,exportedAt,scope:'loaded-filtered-rows',partial:snapshot.partial,count:records.length,records});
  if(encoder.encode(json).length>DIAGNOSTIC_EXPORT_MAX_BYTES)return null;
  return {filename:'weavespace-diagnostics-'+snapshot.source+'-'+exportedAt.replace(/[:.]/g,'-')+'.json',json,count:records.length};
 }catch{return null;}
}
