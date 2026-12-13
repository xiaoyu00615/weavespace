/** Host-only read service. Cursor tokens are random, bounded, expiring and
 * associated with the exact client/workspace/query, never filesystem locators. */
import {randomBytes,createHash} from 'node:crypto';
import {DIAGNOSTIC_EVENT_RULES,DIAGNOSTIC_RESULTS,DIAGNOSTIC_RETENTION,type DiagnosticEvent} from '../../../packages/contracts/diagnostic-event.ts';
import type {createDiagnosticRecorder} from '../../../packages/observability/diagnostic-recorder.ts';
const UUID='[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
const runPattern=new RegExp('^run-'+UUID+'$'),tracePattern=new RegExp('^trace-'+UUID+'$');
const levels=['DEBUG','INFO','WARN','ERROR'],modules=['host','plugin','configuration','command','ai','file'];
const tokenPattern=/^[A-Za-z0-9_-]{43}$/;
const keys=['source','workspaceKey','limit','cursor','level','module','event','result','runId','traceId','from','to'];
const digest=(x:string)=>createHash('sha256').update(x).digest('hex');
const utc=(v:unknown):v is string=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(Date.parse(v)).toISOString()===v;
type Filter={level?:string;module?:string;event?:string;result?:string;runId?:string;traceId?:string;from?:string;to?:string};
type Query={source:'live'|'history';workspaceKey:string|null;limit:number;cursor?:string;filter:Filter};
function parse(raw:Record<string,unknown>):Query|null{
 if(Object.keys(raw).some(k=>!keys.includes(k))||!(raw.source==='live'||raw.source==='history')||
  !(raw.workspaceKey===null||typeof raw.workspaceKey==='string'&&/^[a-f0-9]{64}$/.test(raw.workspaceKey)))return null;
 const limit=raw.limit??100;if(typeof limit!=='number'||!Number.isSafeInteger(limit)||limit<1||limit>DIAGNOSTIC_RETENTION.maxPageSize)return null;
 if(Object.hasOwn(raw,'cursor')&&(typeof raw.cursor!=='string'||!tokenPattern.test(raw.cursor)))return null;
 const filter:Filter={};
 for(const key of ['level','module','event','result','runId','traceId','from','to'] as const){
  if(!Object.hasOwn(raw,key))continue;const v=raw[key];if(typeof v!=='string')return null;
  if(key==='level'&&!levels.includes(v)||key==='module'&&!modules.includes(v)||key==='event'&&(!Object.hasOwn(DIAGNOSTIC_EVENT_RULES,v)||DIAGNOSTIC_EVENT_RULES[v as keyof typeof DIAGNOSTIC_EVENT_RULES]==='shell')||key==='result'&&!(DIAGNOSTIC_RESULTS as readonly string[]).includes(v)||key==='runId'&&!runPattern.test(v)||key==='traceId'&&!tracePattern.test(v)||(key==='from'||key==='to')&&!utc(v))return null;
  filter[key]=v;
 }
 if(filter.from&&filter.to&&filter.from>filter.to)return null;
 return {source:raw.source,workspaceKey:raw.workspaceKey,limit,...(typeof raw.cursor==='string'?{cursor:raw.cursor}:{}),filter};
}
function matches(row:DiagnosticEvent,f:Filter):boolean{
 return (!f.level||row.level===f.level)&&(!f.module||row.module===f.module)&&(!f.event||row.event===f.event)&&(!f.result||row.result===f.result)&&(!f.runId||row.runId===f.runId)&&(!f.traceId||row.traceId===f.traceId)&&(!f.from||row.timestamp>=f.from)&&(!f.to||row.timestamp<=f.to);
}
type Position={kind:'live';after:number}|{kind:'history';revision:string;segment:number;offset:number};
type Cursor={binding:string;position:Position;expires:number};
export function createDiagnosticReader(recorder:ReturnType<typeof createDiagnosticRecorder>,clock:()=>number=Date.now){
 const cursors=new Map<string,Cursor>();const MAX_CURSORS=256,TTL=10*60*1000;
 const fail=(httpStatus:number,status:'invalid'|'denied'|'stale'|'gap'|'unavailable')=>({httpStatus,body:{status}});
 function issue(binding:string,position:Position){
  const now=clock();
  for(const [k,v] of cursors)if(v.expires<=now)cursors.delete(k);
  while(cursors.size>=MAX_CURSORS)cursors.delete(cursors.keys().next().value!);
  const token=randomBytes(32).toString('base64url');
  cursors.set(token,{binding,position,expires:now+TTL});return token;
 }
 function read(raw:Record<string,unknown>,clientToken:string,workspaceKey:string|null){
  const q=parse(raw);if(!q)return fail(400,'invalid');
  if(q.workspaceKey!==workspaceKey)return fail(403,'denied');
  const binding=digest(JSON.stringify([recorder.runId,digest(clientToken),workspaceKey,q.source,q.limit,q.filter]));
  let pos:Position|undefined;
  if(q.cursor){
   const c=cursors.get(q.cursor);
   if(!c||c.expires<=clock()||c.binding!==binding||c.position.kind!==q.source)return fail(409,'stale');
   pos=c.position;
  }
  const rows:DiagnosticEvent[]=[];
  const result=(next:Position|null,hasMore:boolean,truncated=false)=>({httpStatus:200,body:{status:'ready',scope:'managed-host',source:q.source,runId:recorder.runId,rows,cursor:next?issue(binding,next):null,hasMore,truncated}});
  if(q.source==='live'){
   const snap=recorder.indexedSnapshot();
   let after=pos?.kind==='live'?pos.after:snap.oldest-1;
   if(after<snap.oldest-1||after>snap.latest)return fail(409,'gap');
   for(const r of snap.rows){
    if(r.sequence<=after)continue;
    after=r.sequence;if(matches(r.row,q.filter))rows.push(r.row);
    if(rows.length===q.limit)break;
   }
   return result({kind:'live',after},after<snap.latest,!pos&&snap.oldest>1);
  }
  const reader=recorder.historyReader(),catalog=reader?.catalog();
  if(!reader||!catalog)return fail(503,'unavailable');
  if(pos?.kind==='history'&&pos.revision!==catalog.revision)return fail(409,'stale');
  let segment=pos?.kind==='history'?pos.segment:0,offset=pos?.kind==='history'?pos.offset:0,work=0;
  // Max four 256 KiB segments per request; filters may return empty pages
  // with a continuation. Never aggregate all historical rows into memory.
  while(segment<catalog.segments.length&&rows.length<q.limit&&work<4){
   const info=catalog.segments[segment];
   if(q.filter.runId&&info.runId!==q.filter.runId||q.filter.from&&info.newestAt<Date.parse(q.filter.from)||q.filter.to&&info.oldestAt>Date.parse(q.filter.to)){segment++;offset=0;continue;}
   const batch=reader.readSegment(info.id,catalog.revision);work++;
   if(!batch)return fail(503,'unavailable');
   while(offset<batch.length&&rows.length<q.limit){
    const row=batch[batch.length-1-offset++];if(matches(row,q.filter))rows.push(row);
   }
   if(offset===batch.length){segment++;offset=0;}
  }
  const more=segment<catalog.segments.length;
  return result(more?{kind:'history',revision:catalog.revision,segment,offset}:null,more);
 }
 return Object.freeze({read,close(){cursors.clear();}});
}
