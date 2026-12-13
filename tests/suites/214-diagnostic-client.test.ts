import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createDiagnosticRecorder} from '../../packages/observability/index.ts';
import {createDiagnosticClient,parseDiagnosticPage,type DiagnosticQuery,type DiagnosticPage,type DiagnosticClient} from '../../apps/shell/src/client/diagnostic-client.ts';
import {createDiagnosticSession} from '../../apps/shell/src/diagnostics/diagnostic-session.ts';
import {buildDiagnosticQuery,emptyFilters} from '../../apps/shell/src/diagnostics/diagnostic-filter-model.ts';
const key='a'.repeat(64),token='t'.repeat(43),cursor='c'.repeat(43),query:DiagnosticQuery={source:'live',limit:100};
const rec=createDiagnosticRecorder([]);rec.logger.info('HOST_READY',{result:'READY',content:'private-canary'});
const row=rec.snapshot()[0];
const wire=(extra:Record<string,unknown>={})=>({status:'ready',scope:'managed-host',source:'live',runId:rec.runId,rows:[row],cursor,hasMore:false,truncated:false,...extra});
const json=(value:unknown,status=200)=>new Response(JSON.stringify(value),{status,headers:{'content-type':'application/json'}});
test('DIAG03B2-01 strict renderer projection rejects extra raw fields, foreign live run and wrong filter',()=>{
 assert.equal(parseDiagnosticPage(wire(),query,new Set()).status,'ready');
 for(const raw of [wire({rows:[{...row,apiKey:'secret'}]}),wire({rows:[{...row,source:'shell'}]}),wire({rows:[{...row,runId:'run-00000000-0000-4000-8000-000000000000'}]}),wire({cursor:null}),wire({rows:Array(201).fill(row)}),wire({unknown:'secret'})])assert.equal(parseDiagnosticPage(raw,query,new Set()).status,'invalid');
 assert.equal(parseDiagnosticPage(wire(),{...query,level:'ERROR'},new Set()).status,'invalid');
});
test('DIAG03B2-02 transport same-origin, token reused for cursor, no implicit reauthorization',async()=>{
 let calls:string[]=[],headers:string[]=[];let denied=false;
 const fetcher:typeof fetch=async(input,init)=>{
  const path=String(input);calls.push(path);assert.equal(init?.cache,'no-store');assert.equal(init?.redirect,'error');
  if(path==='/api/health')return json({status:'APPLIED',mode:'live',workspaceMode:'multi',workspaceKey:key});
  if(path==='/api/session-token')return json({status:'APPLIED',token});
  assert.equal(path,'/api/diagnostics/read');assert.equal(init?.method,'POST');headers.push(new Headers(init?.headers).get('x-ws-token')??'');
  const b=JSON.parse(String(init?.body));assert.equal(b.workspaceKey,key);assert.equal(b.cursor,headers.length===1?undefined:cursor);
  return denied?json({status:'denied'},403):json(wire());
 };
 const client=createDiagnosticClient({workspaceKey:key,allowed:()=>true,knownPluginIds:new Set(),fetcher});
 assert.equal((await client.read(query,null,new AbortController().signal)).status,'ready');
 assert.equal((await client.read(query,cursor,new AbortController().signal)).status,'ready');
 denied=true;assert.equal((await client.read(query,cursor,new AbortController().signal)).status,'denied');
 assert.equal(calls.filter(p=>p==='/api/session-token').length,1);assert.deepEqual(headers,[token,token,token]);
 client.reset();assert.equal((await client.read(query,cursor,new AbortController().signal)).status,'stale');
});
test('DIAG03B2-03 wrong scope and oversized response fail closed; no token on mismatch',async()=>{
 let calls:string[]=[];
 const mismatch:typeof fetch=async(input)=>{calls.push(String(input));return json({status:'APPLIED',mode:'live',workspaceMode:'multi',workspaceKey:'b'.repeat(64)});};
 assert.equal((await createDiagnosticClient({workspaceKey:key,allowed:()=>true,knownPluginIds:new Set(),fetcher:mismatch}).read(query,null,new AbortController().signal)).status,'denied');
 assert.deepEqual(calls,['/api/health']);
 const big:typeof fetch=async(input)=>String(input)==='/api/health'?json({status:'APPLIED',mode:'live',workspaceMode:'multi',workspaceKey:key}):String(input)==='/api/session-token'?json({status:'APPLIED',token}):new Response('x'.repeat(512*1024+1),{headers:{'content-type':'application/json'}});
 assert.equal((await createDiagnosticClient({workspaceKey:key,allowed:()=>true,knownPluginIds:new Set(),fetcher:big}).read(query,null,new AbortController().signal)).status,'invalid');
});
function ready():DiagnosticPage{return {status:'ready',source:'live',runId:rec.runId,rows:[row],cursor,hasMore:false,truncated:false};}
const tick=()=>new Promise<void>(r=>setImmediate(r));
test('DIAG03B2-04 pause cancels late response, resume same cursor, filters reset and scope invalidates',async()=>{
 const pending:{resolve:(v:DiagnosticPage)=>void;signal:AbortSignal;cursor:string|null}[]=[];let resets=0,allowed=true;
 const client:DiagnosticClient={reset(){resets++;},read(_q,c,signal){return new Promise(resolve=>pending.push({resolve,signal,cursor:c}));}};
 const s=createDiagnosticSession(client,query,()=>{},()=>allowed);
 s.start(query);assert.equal(pending.length,1);s.pause();assert.equal(pending[0].signal.aborted,true);assert.equal(s.snapshot().phase,'idle');
 pending[0].resolve(ready());await tick();assert.equal(s.snapshot().rows.length,0);
 s.resume();pending[1].resolve(ready());await tick();assert.equal(s.snapshot().rows.length,1);
 const advance=s.next();assert.equal(pending[2].cursor,cursor);s.start({...query,level:'WARN'});assert.equal(pending[2].signal.aborted,true);assert.equal(pending[3].cursor,null);
 pending[2].resolve(ready());await advance;assert.equal(s.snapshot().rows.length,0);
 allowed=false;s.invalidate();pending[3].resolve(ready());await tick();assert.equal(s.snapshot().phase,'denied');assert.equal(s.snapshot().rows.length,0);assert.ok(resets>=3);s.dispose();
});
test('DIAG03B2-05 gap/stale pauses and requires restart; view bounded without content deduplication',async()=>{
 let page:DiagnosticPage={...ready(),rows:Array(100).fill(row)} as DiagnosticPage;
 let requests=0;const client:DiagnosticClient={reset(){},async read(){requests++;return page;}};
 const s=createDiagnosticSession(client,query,()=>{},()=>true);
 s.start(query);await tick();for(let i=0;i<11;i++)await s.next();
 assert.equal(s.snapshot().rows.length,1000);assert.equal(s.snapshot().clipped,200);
 page={status:'gap'};await s.next();assert.equal(s.snapshot().phase,'gap');assert.equal(s.snapshot().paused,true);
 const before=requests;s.resume();await s.next();assert.equal(requests,before);
 page=ready();s.start(query);await tick();assert.equal(s.snapshot().rows.length,1);assert.equal(s.snapshot().clipped,0);s.dispose();
});

test('DIAGUI01B-01 complete filter model admits canonical values, rejects invalid combinations and local dates',()=>{
 const draft={...emptyFilters(),level:'INFO',module:'file',event:'FILE_OPERATION_RESULT',result:'APPLIED',runId:rec.runId,traceId:'trace-00000000-0000-4000-8000-000000000000',from:'2026-12-12T12:00',to:'2026-12-13T12:00'};
 assert.deepEqual(buildDiagnosticQuery('history',draft),{source:'history',limit:100,level:'INFO',module:'file',event:'FILE_OPERATION_RESULT',result:'APPLIED',runId:rec.runId,traceId:draft.traceId,from:new Date(draft.from).toISOString(),to:new Date(draft.to).toISOString()});
 for(const patch of [{module:'shell'},{event:'SHELL_READY'},{event:'HOST_READY'},{level:'secret'},{result:'anything'},{runId:'invalid'},{traceId:'invalid'},{from:'2026-02-30T12:00'},{from:'2026-12-14T12:00'},{from:'2026-12-12T12:00Z'}])assert.equal(buildDiagnosticQuery('history',{...draft,...patch}),null);
 assert.deepEqual(buildDiagnosticQuery('live',emptyFilters()),query);
});
test('DIAGUI01B-02 transport failure is distinct from malformed response',async()=>{
 const options={workspaceKey:key,allowed:()=>true,knownPluginIds:new Set<string>()};
 const offline:typeof fetch=async()=>{throw new TypeError('fixture transport failure');};
 assert.equal((await createDiagnosticClient({...options,fetcher:offline}).read(query,null,new AbortController().signal)).status,'network');
 const malformed:typeof fetch=async()=>new Response('{invalid',{headers:{'content-type':'application/json'}});
 assert.equal((await createDiagnosticClient({...options,fetcher:malformed}).read(query,null,new AbortController().signal)).status,'invalid');
});
