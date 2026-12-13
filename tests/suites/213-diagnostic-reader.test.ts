import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync,realpathSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createDiagnosticRecorder} from '../../packages/observability/index.ts';
import {createDiagnosticReader} from '../../apps/server/src/diagnostic-reader.ts';
import {createShellServer} from '../../apps/server/src/server.ts';
import {createDiagnosticHistory,type DiagnosticHistoryPort} from '../../packages/observability/diagnostic-history-store.ts';
import {encodeDiagnosticSegment,diagnosticSegmentName} from '../../packages/observability/diagnostic-history-segment.ts';
const at=Date.parse('2026-12-13T12:00:00.000Z'),key='a'.repeat(64),client='client-a';
const live={source:'live',workspaceKey:key};
function r(maxRecords=2048){return createDiagnosticRecorder([],{maxRecords,clock:()=>new Date(at)});}
const body=(x:ReturnType<ReturnType<typeof createDiagnosticReader>['read']>)=>x.body as {status:string;rows?:readonly {event:string;result?:string;runId:string}[];cursor?:string|null;hasMore?:boolean;truncated?:boolean};
test('DIAG03B-01 live exact order, equal events distinct, filtered pagination and incremental tail',()=>{
 const rec=r(),service=createDiagnosticReader(rec,()=>at);
 rec.logger.info('HOST_READY',{result:'READY',content:'secret-canary'});
 rec.logger.info('HOST_READY',{result:'READY'});
 rec.logger.warn('AI_REQUEST_RESULT',{result:'FAILED',action:'send-text'});
 const query={...live,limit:1,event:'HOST_READY'};
 const a=body(service.read(query,client,key));assert.equal(a.rows?.length,1);assert.equal(a.hasMore,true);
 const b=body(service.read({...query,cursor:a.cursor},client,key));assert.deepEqual(b.rows,a.rows);
 const c=body(service.read({...query,cursor:b.cursor},client,key));assert.deepEqual(c.rows,[]);assert.equal(c.hasMore,false);
 rec.logger.info('HOST_READY',{result:'READY'});
 const d=body(service.read({...query,cursor:c.cursor},client,key));assert.equal(d.rows?.length,1);
 assert.equal(JSON.stringify([a,b,c,d]).includes('secret-canary'),false);
});
test('DIAG03B-02 cursor binds client, query, workspace, run; gaps, expiry and invalid input',()=>{
 const rec=r(2);let now=at;const reader=createDiagnosticReader(rec,()=>now);
 rec.logger.info('HOST_READY',{result:'READY'});
 const query={...live,limit:1};const first=body(reader.read(query,client,key));
 assert.equal(reader.read({...query,cursor:first.cursor},'foreign',key).httpStatus,409);
 assert.equal(reader.read({...query,level:'INFO',cursor:first.cursor},client,key).httpStatus,409);
 assert.equal(reader.read({...query,cursor:first.cursor},client,'b'.repeat(64)).httpStatus,403);
 assert.equal(createDiagnosticReader(r()).read({...query,cursor:first.cursor},client,key).httpStatus,409);
 for(let i=0;i<4;i++)rec.logger.info('HOST_READY',{result:'READY'});
 assert.equal(body(reader.read({...query,cursor:first.cursor},client,key)).status,'gap');
 const fresh=body(reader.read(query,client,key));assert.equal(fresh.truncated,true);
 now+=600001;assert.equal(body(reader.read({...query,cursor:fresh.cursor},client,key)).status,'stale');
 for(const invalid of [{limit:201},{limit:0},{limit:'5'},{path:'../'},{projectId:'foreign'},{source:'shell'},{from:'2026-02-30T00:00:00.000Z'},{module:'shell'},{cursor:'bad'}])assert.equal(reader.read({...live,...invalid},client,key).httpStatus,400);
});
function historyFixture(){
 const rows=new Map<string,{identity:string;bytes:Buffer}>();let n=0,reads=0,mutations=0,closed=false;
 const put=(id:string,bytes:Buffer)=>rows.set(diagnosticSegmentName(id),{identity:'1:'+(++n)+':1',bytes:Buffer.from(bytes)});
 const port:DiagnosticHistoryPort={list:()=>[...rows.keys()],read(name){reads++;const x=rows.get(name);if(!x)throw Error('missing');return {identity:x.identity,bytes:Buffer.from(x.bytes)};},publish(id,bytes){mutations++;put(id,bytes);},removeVerified(name){mutations++;rows.delete(name);},close(){closed=true;}};
 const old=r();old.logger.info('HOST_READY',{result:'READY'});
 for(let i=0;i<6;i++){const id=randomUUID();put(id,encodeDiagnosticSegment(id,old.runId,old.snapshot(),new Set()));}
 const rec=r(),h=createDiagnosticHistory(port,rec.runId,new Set(),()=>at);rec.attachHistory(h);
 return {rows,put,rec,h,stats:()=>({reads,mutations,closed})};
}
test('DIAG03B-03 history bounded four segments, no disk mutations on read, stale on rotation, independent current run',()=>{
 const f=historyFixture(),service=createDiagnosticReader(f.rec,()=>at),q={source:'history',workspaceKey:key,limit:200};
 const before=f.stats(),a=body(service.read(q,client,key));assert.equal(a.rows?.length,4);assert.equal(a.hasMore,true);
 assert.equal(f.stats().reads-before.reads,4);assert.equal(f.stats().mutations,before.mutations);
 assert.ok(a.rows?.every(row=>row.runId!==f.rec.runId));
 const b=body(service.read({...q,cursor:a.cursor},client,key));assert.equal(b.rows?.length,2);assert.equal(b.hasMore,false);assert.equal(b.cursor,null);
 const filtered=body(service.read({...q,event:'AI_REQUEST_RESULT'},client,key));assert.deepEqual(filtered.rows,[]);assert.equal(filtered.hasMore,true);
 f.rec.logger.info('HOST_READY',{result:'READY'});f.h.flush();
 assert.equal(body(service.read({...q,cursor:a.cursor},client,key)).status,'stale');
 f.h.close();
});
test('DIAG03B-04 history tamper denies page without partial result, live still available',()=>{
 const f=historyFixture(),service=createDiagnosticReader(f.rec,()=>at),q={source:'history',workspaceKey:key};
 for(const x of f.rows.values())x.bytes=Buffer.from('changed');
 const before=f.stats(),a=service.read(q,client,key);assert.equal(a.httpStatus,503);assert.equal(body(a).rows,undefined);
 assert.equal(f.stats().mutations,before.mutations);assert.equal(f.stats().closed,true);
 f.rec.logger.info('HOST_READY',{result:'READY'});assert.equal(body(service.read(live,client,key)).rows?.length,1);
});
test('DIAG03B-05 actual HTTP managed read admission, no-store, strict scope and legacy refusal',async()=>{
 const root=mkdtempSync(join(realpathSync.native(tmpdir()),'ws-diag-read-'));let server:Awaited<ReturnType<typeof createShellServer>>|undefined;
 try{
  const rec=r();rec.logger.info('HOST_READY',{result:'READY',path:root});
  server=await createShellServer({managedStore:{dir:root},port:0,diagnosticLogger:rec.logger,diagnosticRecorder:rec});
  const url=server.url,token=(await(await fetch(url+'/api/session-token')).json() as {token:string}).token;
  const health=await(await fetch(url+'/api/health')).json() as {workspaceKey?:string};
  const q={source:'live',workspaceKey:health.workspaceKey??null};
  const post=(payload:unknown,headers:Record<string,string>={origin:url,'x-ws-token':token})=>fetch(url+'/api/diagnostics/read',{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(payload)});
  const response=await post(q);assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'no-store');const text=await response.text();assert.equal(text.includes(root),false);assert.equal(JSON.parse(text).rows[0].event,'HOST_READY');
  assert.equal((await post(q,{origin:url})).status,403);
  assert.equal((await post(q,{'x-ws-token':token})).status,403);
  assert.equal((await post(q,{origin:'https://foreign.test','x-ws-token':token})).status,403);
  assert.equal((await post(q,{origin:url,'x-ws-token':token,'sec-fetch-site':'cross-site'})).status,403);
  assert.equal((await post({...q,workspaceKey:'f'.repeat(64)})).status,403);
  assert.equal((await post({...q,path:'../workspace.json'})).status,400);
  assert.equal((await post({...q,extra:'x'.repeat(5000)})).status,413);
  assert.equal((await fetch(url+'/api/diagnostics/read')).status,405);
  await server.close();server=await createShellServer({rootDir:root,port:0,diagnosticLogger:rec.logger,diagnosticRecorder:rec});
  const legacy=server.url,lt=(await(await fetch(legacy+'/api/session-token')).json() as {token:string}).token;
  assert.equal((await fetch(legacy+'/api/diagnostics/read',{method:'POST',headers:{'content-type':'application/json',origin:legacy,'x-ws-token':lt},body:JSON.stringify(q)})).status,503);
 }finally{await server?.close();rmSync(root,{recursive:true,force:true});}
});
