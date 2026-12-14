import {projectResourceReference,resourceRequestKey,type ResourceReference} from '../../../../packages/contracts/resource-view.ts';
import {RESOURCE_VIEW_LIMITS,measuredPixels,type ResourceViewLimits,type RasterSize} from './resource-budget.ts';

type Status='queued'|'loading'|'ready'|'error';
type Failure='read-failed'|'invalid-bytes'|'invalid-dimensions'|'encoded-budget'|'pixel-budget';
interface Entry{
 readonly key:string;readonly ref:ResourceReference;readonly ids:Set<string>;
 status:Status;operation?:AbortController;bytes?:Uint8Array;pixels?:number;error?:Failure;
}
export interface ResourceReadPort{
 /** Must allocate at most maxBytes, observe allowed at async boundaries and honor abort.
  * Only the trusted Shell read adapter supplies this port. */
 read(ref:ResourceReference,signal:AbortSignal,allowed:()=>boolean,maxBytes:number):Promise<Uint8Array>;
 admitted(ref:ResourceReference):boolean;
 inspect(ref:ResourceReference,bytes:Uint8Array):RasterSize|null;
}
export type ResourceOpenResult='opened'|'already-open'|'denied'|'view-limit'|'pixel-budget';
export function createResourceController(port:ResourceReadPort,limits:ResourceViewLimits=RESOURCE_VIEW_LIMITS){
 // Caller may choose stricter limits only. Copy to prevent mutation mid-flight.
 for(const key of Object.keys(RESOURCE_VIEW_LIMITS) as (keyof ResourceViewLimits)[]){
  if(!Number.isSafeInteger(limits[key])||limits[key]<1||limits[key]>RESOURCE_VIEW_LIMITS[key])throw Error('Invalid resource limits');
 }
 limits=Object.freeze({...limits});
 if(limits.encodedBytes<limits.itemBytes||limits.totalPixels<limits.itemPixels)throw Error('Inconsistent resource limits');
 const entries=new Map<string,Entry>(),views=new Map<string,Entry>();
 const listeners=new Set<()=>void>();
 let active=0,revision=0,disposed=false;
 const notify=()=>{revision++;for(const listener of [...listeners]){try{listener();}catch{/* observers do not own requests */}}};
 const admitted=(ref:ResourceReference)=>{try{return port.admitted(ref);}catch{return false;}};
 function stats(){
  let encoded=0,pixels=0;
  for(const entry of entries.values())if(entry.status==='ready'){
   encoded+=entry.bytes!.byteLength;pixels+=entry.pixels!*entry.ids.size;
  }
  return {views:views.size,entries:entries.size,active,encoded,reserved:active*limits.itemBytes,pixels};
 }
 function live(entry:Entry){return !disposed&&entries.get(entry.key)===entry&&entry.ids.size>0&&admitted(entry.ref);}
 function remove(entry:Entry){
  if(entries.get(entry.key)!==entry)return;
  entries.delete(entry.key);for(const id of entry.ids)views.delete(id);
  entry.ids.clear();entry.bytes=undefined;entry.pixels=undefined;entry.operation?.abort();
  // An aborted read still owns its slot/reservation until the port settles.
 }
 function fail(entry:Entry,error:Failure){entry.status='error';entry.error=error;entry.bytes=undefined;entry.pixels=undefined;}
 function prune(){for(const entry of entries.values())if(!admitted(entry.ref))remove(entry);}
 function pump(){
  if(disposed)return;
  prune();
  for(const entry of entries.values()){
   if(entry.status!=='queued')continue;
   if(active>=limits.concurrent)break;
   const usage=stats();
   if(usage.encoded+usage.reserved+limits.itemBytes>limits.encodedBytes){
    if(active===0)fail(entry,'encoded-budget');
    break;
   }
   start(entry);
  }
  // No in-flight work can free a retained cache; do not leave blocked views spinning.
  if(active===0){
   for(const entry of entries.values())if(entry.status==='queued')fail(entry,'encoded-budget');
  }
 }
 function start(entry:Entry){
  const operation=new AbortController();entry.operation=operation;entry.status='loading';active++;
  const allowed=()=>live(entry)&&entry.operation===operation&&!operation.signal.aborted;
  void (async()=>{
   try{
    // Defer the port invocation until state changes and notifications are committed.
    await Promise.resolve();
    if(!allowed())return;
    const bytes=await port.read(entry.ref,operation.signal,allowed,limits.itemBytes);
    if(!allowed())return;
    if(!(bytes instanceof Uint8Array)||!(bytes.buffer instanceof ArrayBuffer)||bytes.byteOffset!==0||
      bytes.byteLength!==bytes.buffer.byteLength||bytes.byteLength<1||bytes.byteLength>limits.itemBytes){
     fail(entry,'invalid-bytes');return;
    }
    const pixels=measuredPixels(port.inspect(entry.ref,bytes),limits);
    if(!allowed())return;
    if(pixels===null){fail(entry,'invalid-dimensions');return;}
    if(stats().pixels+pixels*entry.ids.size>limits.totalPixels){fail(entry,'pixel-budget');return;}
    entry.bytes=bytes;entry.pixels=pixels;entry.status='ready';
   }catch{if(allowed())fail(entry,'read-failed');}
   finally{
    if(!live(entry))remove(entry);
    entry.operation=undefined;active--;pump();notify();
   }
  })();
 }
 function close(id:string){
  const entry=views.get(id);if(!entry)return;
  views.delete(id);entry.ids.delete(id);if(!entry.ids.size)remove(entry);
  pump();notify();
 }
 function open(id:string,input:ResourceReference):ResourceOpenResult{
  if(disposed||typeof id!=='string'||!id.trim()||input?.kind!=='project-resource')return 'denied';
  const ref=projectResourceReference(input);if(!ref||!admitted(ref))return 'denied';
  // Revalidation never creates implicit new reads.
  prune();
  if(views.has(id)){pump();notify();return 'already-open';}
  if(views.size>=limits.views){pump();notify();return 'view-limit';}
  const key=resourceRequestKey(ref);
  let entry=entries.get(key);
  if(entry?.status==='ready'&&stats().pixels+entry.pixels!>limits.totalPixels){pump();notify();return 'pixel-budget';}
  if(!entry){entry={key,ref,ids:new Set(),status:'queued'};entries.set(key,entry);}
  entry.ids.add(id);views.set(id,entry);pump();notify();return 'opened';
 }
 return Object.freeze({
  open,close,stats,getRevision:()=>revision,
  subscribe(listener:()=>void){if(disposed)return ()=>{};listeners.add(listener);return ()=>{listeners.delete(listener);};},
  // Bytes are an internal borrowed reference for the trusted renderer, not a public plugin cache.
  getView(id:string){
   const e=views.get(id);if(!e||!live(e))return null;
   return {reference:e.ref,status:e.status,bytes:e.bytes,pixels:e.pixels,error:e.error};
  },
  invalidate(){if(disposed)return;prune();pump();notify();},
  clear(){for(const e of entries.values())remove(e);notify();},
  dispose(){if(disposed)return;disposed=true;for(const e of entries.values())remove(e);notify();listeners.clear();},
 });
}
