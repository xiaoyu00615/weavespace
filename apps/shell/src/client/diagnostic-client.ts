/** Read-only, same-origin, explicitly activated Host diagnostic session.
 * No token/cursor/rows in persistent storage, no arbitrary endpoint or uploads.
 */
import {DIAGNOSTIC_RETENTION,type DiagnosticEvent} from '../../../../packages/contracts/diagnostic-event.ts';
import {projectDiagnosticEvent} from '../../../../packages/observability/diagnostic-projection.ts';
export type DiagnosticQuery={source:'live'|'history';limit:number;level?:string;module?:string;event?:string;result?:string;runId?:string;traceId?:string;from?:string;to?:string};
export type DiagnosticFailure='invalid'|'denied'|'stale'|'gap'|'unavailable'|'network'|'cancelled';
export type DiagnosticPage={status:'ready';source:DiagnosticQuery['source'];runId:string;rows:readonly DiagnosticEvent[];cursor:string|null;hasMore:boolean;truncated:boolean}|{status:DiagnosticFailure};
const cursorPattern=/^[A-Za-z0-9_-]{43}$/;
const runPattern=/^run-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const object=(v:unknown):Record<string,unknown>|null=>v&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:null;
const failure=(status:DiagnosticFailure):DiagnosticPage=>({status});
const encoder=new TextEncoder();
const equal=(a:Record<string,unknown>,b:object)=>Object.keys(a).length===Object.keys(b).length&&Object.entries(b).every(([k,v])=>Object.hasOwn(a,k)&&Object.is(a[k],v));
export function parseDiagnosticPage(raw:unknown,query:DiagnosticQuery,knownPluginIds:ReadonlySet<string>):DiagnosticPage{
 const v=object(raw);
 if(!v||v.status!=='ready'||v.scope!=='managed-host'||v.source!==query.source||typeof v.runId!=='string'||!runPattern.test(v.runId)||typeof v.hasMore!=='boolean'||typeof v.truncated!=='boolean'||
  !(v.cursor===null||typeof v.cursor==='string'&&cursorPattern.test(v.cursor))||!Array.isArray(v.rows)||v.rows.length>query.limit||v.rows.length>DIAGNOSTIC_RETENTION.maxPageSize||
  (query.source==='live'&&v.cursor===null)||(query.source==='history'&&(v.truncated||v.hasMore!==(v.cursor!==null)))||
  Object.keys(v).some(k=>!['status','scope','source','runId','rows','cursor','hasMore','truncated'].includes(k)))return failure('invalid');
 const rows:DiagnosticEvent[]=[];
 for(const rawRow of v.rows){
  const row=object(rawRow);
  if(!row||typeof row.runId!=='string'||Object.hasOwn(row,'source')||row.module==='shell'||(query.source==='live'&&row.runId!==v.runId))return failure('invalid');
  const safe=projectDiagnosticEvent({...row,status:row.result},{runId:row.runId,knownPluginIds});
  if(!safe||!equal(row,safe)||encoder.encode(JSON.stringify(safe)).length+1>DIAGNOSTIC_RETENTION.maxRecordBytes)return failure('invalid');
  for(const k of ['level','module','event','result','runId','traceId'] as const)if(query[k]!==undefined&&safe[k]!==query[k])return failure('invalid');
  if(query.from&&safe.timestamp<query.from||query.to&&safe.timestamp>query.to)return failure('invalid');
  rows.push(safe);
 }
 return {status:'ready',source:query.source,runId:v.runId,rows:Object.freeze(rows),cursor:v.cursor,hasMore:v.hasMore,truncated:v.truncated};
}
async function boundedJson(response:Response,max:number,signal:AbortSignal):Promise<unknown>{
 if(!response.headers.get('content-type')?.toLowerCase().startsWith('application/json')||!response.body){await response.body?.cancel();throw Error('invalid response');}
 const declared=response.headers.get('content-length');if(declared!==null&&(!/^\d+$/.test(declared)||Number(declared)>max)){await response.body.cancel();throw Error('response too large');}
 const reader=response.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true});let size=0,text='';
 try{
  for(;;){signal.throwIfAborted();const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>max)throw Error('response too large');text+=decoder.decode(part.value,{stream:true});}
  signal.throwIfAborted();return JSON.parse(text+decoder.decode());
 }finally{try{await reader.cancel();}catch{}reader.releaseLock();}
}
class DiagnosticTransportError extends Error{}
export function createDiagnosticClient(options:{workspaceKey:string|null;allowed:()=>boolean;knownPluginIds:ReadonlySet<string>;fetcher?:typeof fetch;timeoutMs?:number}){
 const fetcher=options.fetcher??fetch;
 let token:string|undefined,generation=0;
 function reset(){generation++;token=undefined;}
 async function read(query:DiagnosticQuery,cursor:string|null,outer:AbortSignal):Promise<DiagnosticPage>{
  const epoch=generation,signal=AbortSignal.any([outer,AbortSignal.timeout(options.timeoutMs??8000)]);
  const guard=()=>{signal.throwIfAborted();if(epoch!==generation||!options.allowed())throw Error('scope changed');};
  try{
   guard();
   const common={credentials:'same-origin' as const,cache:'no-store' as const,redirect:'error' as const,signal};
   // Health is identity evidence, not authorization. The actual query still
   // requires the Host's managed Store gate and session token.
   const request:typeof fetch=async(input,init)=>{try{return await fetcher(input,init);}catch{throw new DiagnosticTransportError();}};
   const health=await request('/api/health',common);guard();
   if(!health.ok){await health.body?.cancel();return failure('unavailable');}
   const h=object(await boundedJson(health,16384,signal));guard();
   if(!h||h.status!=='APPLIED'||h.mode!=='live'||h.workspaceMode!=='multi'||(h.workspaceKey??null)!==options.workspaceKey)return failure('denied');
   if(!token){
    if(cursor)return failure('stale');
    const response=await request('/api/session-token',common);guard();
    if(!response.ok){await response.body?.cancel();return failure('denied');}
    const b=object(await boundedJson(response,16384,signal));guard();
    if(!b||b.status!=='APPLIED'||typeof b.token!=='string'||!cursorPattern.test(b.token))return failure('invalid');
    token=b.token;
   }
   const response=await request('/api/diagnostics/read',{...common,method:'POST',headers:{'content-type':'application/json','x-ws-token':token},
    body:JSON.stringify({...query,workspaceKey:options.workspaceKey,...(cursor?{cursor}:{})})});guard();
   if(!response.ok){
    if(response.status===403){await response.body?.cancel();return failure('denied');}
    if(response.status===503||response.status===404){await response.body?.cancel();return failure('unavailable');}
    if(response.status===409){const b=object(await boundedJson(response,4096,signal));guard();return failure(b?.status==='gap'?'gap':b?.status==='stale'?'stale':'invalid');}
    await response.body?.cancel();return failure('invalid');
   }
   const result=parseDiagnosticPage(await boundedJson(response,512*1024,signal),query,options.knownPluginIds);guard();return result;
  }catch(error){return failure(outer.aborted||epoch!==generation?'cancelled':!options.allowed()?'denied':signal.aborted||error instanceof DiagnosticTransportError?'network':'invalid');}
 }
 return Object.freeze({read,reset});
}
export type DiagnosticClient=ReturnType<typeof createDiagnosticClient>;
