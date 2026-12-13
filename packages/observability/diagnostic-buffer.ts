/** Platform-neutral bounded safe buffer. No Node or browser authority. */
import {projectDiagnosticEvent,type DiagnosticProjectionScope} from './diagnostic-projection.ts';
import {DIAGNOSTIC_RETENTION,type DiagnosticEvent} from '../contracts/diagnostic-event.ts';
export function createProjectedDiagnosticBuffer(scope:DiagnosticProjectionScope,options:{maxRecords?:number;maxBytes?:number}={}){
 const maxRecords=options.maxRecords??2048,maxBytes=options.maxBytes??2*1024*1024;
 if(!Number.isSafeInteger(maxRecords)||maxRecords<1||maxRecords>2048||!Number.isSafeInteger(maxBytes)||maxBytes<1||maxBytes>2*1024*1024)throw new RangeError('Invalid diagnostic buffer bounds');
 const records:{row:DiagnosticEvent;bytes:number;sequence:number}[]=[];let bytes=0,dropped=0,rejected=0,sequence=0;
 const encoder=new TextEncoder();
 return Object.freeze({
  append(raw:unknown):DiagnosticEvent|undefined{
   try{
    const row=projectDiagnosticEvent(raw,scope);if(!row){rejected++;return;}
    const size=encoder.encode(JSON.stringify(row)).byteLength+1;
    if(size>DIAGNOSTIC_RETENTION.maxRecordBytes||size>maxBytes){dropped++;return;}
    while(records.length&&(records.length>=maxRecords||bytes+size>maxBytes)){bytes-=records.shift()!.bytes;dropped++;}
    records.push({row,bytes:size,sequence:++sequence});bytes+=size;return row;
   }catch{rejected++;}
  },
  snapshot:()=>Object.freeze(records.map(r=>r.row)),
  indexedSnapshot:()=>Object.freeze({latest:sequence,oldest:records[0]?.sequence??sequence+1,rows:Object.freeze(records.map(({row,sequence})=>Object.freeze({row,sequence})))}),
  health:()=>Object.freeze({records:records.length,bytes,dropped,rejected})
 });
}
