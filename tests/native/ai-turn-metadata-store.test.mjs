import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createRequire} from 'node:module';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,realpathSync,rmSync,readFileSync,writeFileSync,readdirSync,linkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {execFileSync} from 'node:child_process';
import {readStoredSession,appendStoredSession,readStoredTurns,appendStoredTurnMessage,writeStoredTurnTerminal,writeStoredRunMetrics} from '../../packages/storage/ai-session-store.ts';
import {planSessionAppend} from '../../packages/storage/ai-session-transaction.ts';
import {messageMetadataName,terminalMetadataName,runMetricsName} from '../../packages/storage/ai-turn-metadata.ts';
const native=createRequire(import.meta.url)(resolve('packages/storage/native/windows/build/Release/ai_session_native.node'));
// Node-API napi_default exports need not be enumerable. Do not spread native.
const nativePort={readFile:native.readFile,createFile:native.createFile,publishNoReplace:native.publishNoReplace,discardStagedFile:native.discardStagedFile,close:native.close};
const root=realpathSync.native(tmpdir());
const A={profileId:'agnes',label:'Agnes',wireModel:'agnes-v1'},B={profileId:'other',label:'Other',wireModel:'other-v2'};
const at='2026-12-13T01:00:00.000Z',later='2026-12-13T01:00:01.000Z';
const req=(head,role,content)=>({mutationId:randomUUID(),expectedHead:head,message:{role,content}});
const user=(r,turnId=randomUUID(),model=A)=>({turnId,role:'user',displayName:'鱼玖',model,at,chars:Array.from(r.message.content).length});
const assistant=(r,u,turnId,model=A)=>({turnId,role:'assistant',userDigest:u.digest,model,at:later,chars:Array.from(r.message.content).length});
const term=(turnId,status='failed')=>({turnId,status,at:later,stage:status==='cancelled'?'cancel':status==='unconfirmed'?'assistant-append':'model',...(status==='cancelled'?{}:{code:status==='unconfirmed'?'unknown':'provider'})});
const fail=(code='EIO')=>Object.assign(Error('fixture I/O'),{code});
const committed=r=>{assert.equal(r.status,'committed');return r;};
function fixture(fn){
 const dir=mkdtempSync(join(root,'ws-aiux02-store-'));let parent;
 try{parent=native.openDirectory(dir);return fn({port:nativePort,parent,scope:{projectDataId:randomUUID(),sessionId:randomUUID()},authorized:()=>true},dir);}
 finally{if(parent)native.close(parent);rmSync(dir,{recursive:true,force:true});}
}
function ready(c){const r=readStoredTurns(c);assert.equal(r.status,'ready');return r;}
function putUser(c,head=null,content='你好😀'){const r=req(head,'user',content),m=user(r);return {r,m,receipt:committed(appendStoredTurnMessage(c,r,m))};}
test('AIUX02-S01 actual NTFS metadata and V1 body survive fresh handle, two models and exact retry',()=>fixture((c,dir)=>{
 const a=putUser(c),q=req(a.receipt.digest,'assistant','回答😀'),m=assistant(q,a.receipt,a.m.turnId);
 const b=committed(appendStoredTurnMessage(c,q,m)),x=putUser(c,b.digest,'next'),n=req(x.receipt.digest,'assistant','other');
 // Use a different actual model for the second turn in a separate request.
 assert.equal(appendStoredTurnMessage(c,n,assistant(n,x.receipt,x.m.turnId,B)).status,'conflict');
 const y=req(x.receipt.digest,'assistant','ok');const z=committed(appendStoredTurnMessage(c,y,assistant(y,x.receipt,x.m.turnId)));
 const next=req(z.digest,'user','new model'),nm=user(next,randomUUID(),B),nr=committed(appendStoredTurnMessage(c,next,nm));
 const last=req(nr.digest,'assistant','B answer');committed(appendStoredTurnMessage(c,last,assistant(last,nr,nm.turnId,B)));
 const h=native.openDirectory(dir);
 try{
  const reopened={...c,parent:h},t=ready(reopened);
  assert.deepEqual(t.turns.map(t=>[t.status,t.user.metadata.model.wireModel]),[['completed',A.wireModel],['completed',A.wireModel],['completed',B.wireModel]]);
  assert.equal(t.turns[0].user.metadata.chars,3);
  assert.equal(appendStoredTurnMessage(reopened,a.r,a.m).status,'duplicate');
  assert.equal(appendStoredTurnMessage(reopened,a.r,{...a.m,displayName:'changed'}).status,'conflict');
  const bytes=JSON.parse(readFileSync(join(dir,'commit-000001.json'),'utf8'));
  assert.deepEqual(Object.keys(bytes.message),['role','content']);assert.equal(bytes.version,1);
  assert.equal(readStoredSession(reopened).messages.length,6);
 }finally{native.close(h);}
}));
test('AIUX02-S02 failed/cancelled terminal bound to committed user; no arbitrary retrofit',()=>fixture((c,dir)=>{
 const a=putUser(c),t=term(a.m.turnId);
 committed(writeStoredTurnTerminal(c,a.receipt.digest,t));
 assert.equal(writeStoredTurnTerminal(c,a.receipt.digest,t).status,'duplicate');
 assert.equal(writeStoredTurnTerminal(c,a.receipt.digest,term(a.m.turnId,'cancelled')).status,'conflict');
 const b=putUser(c,a.receipt.digest);
 assert.equal(writeStoredTurnTerminal(c,b.receipt.digest,term(a.m.turnId)).status,'conflict');
 committed(writeStoredTurnTerminal(c,b.receipt.digest,term(b.m.turnId,'cancelled')));
 const legacy=req(b.receipt.digest,'user','legacy'),l=committed(appendStoredSession(c,legacy));
 assert.equal(appendStoredTurnMessage(c,legacy,user(legacy)).status,'conflict');
 assert.equal(writeStoredTurnTerminal(c,l.digest,term(randomUUID())).status,'conflict');
 assert.deepEqual(ready(c).turns.map(t=>t.status),['failed','cancelled','legacy']);
 assert.equal(readdirSync(dir).filter(x=>x.startsWith('turn-end-')).length,2);
}));
test('AIUX02-S03 competing V1 writer wins slot; orphan attachment not adopted',()=>fixture((c,dir)=>{
 const q=req(null,'user','loser'),m=user(q),winner=req(null,'user','winner');let won;
 const port={...nativePort,publishNoReplace:(parent,h,name)=>{
  if(name==='commit-000001.json')won=appendStoredSession(c,winner);
  return native.publishNoReplace(parent,h,name);
 }};
 assert.equal(appendStoredTurnMessage({...c,port},q,m).status,'conflict');committed(won);
 assert.deepEqual(readStoredSession(c).messages,[winner.message]);
 assert.deepEqual(ready(c).turns.map(t=>t.status),['legacy']);
 assert.equal(readdirSync(dir).filter(n=>n.startsWith('turn-message-')).length,1);
}));
test('AIUX02-S04 unknown metadata publication cannot publish body or retry automatically',()=>fixture((c,dir)=>{
 const q=req(null,'user','unknown sidecar'),m=user(q);let attempts=0;
 const port={...nativePort,publishNoReplace:(parent,h,name)=>{
  attempts++;native.publishNoReplace(parent,h,name);throw fail();
 },discardStagedFile:()=>assert.fail('no discard after publication')};
 assert.equal(appendStoredTurnMessage({...c,port},q,m).status,'unknown');assert.equal(attempts,1);
 assert.equal(readStoredSession(c).revision,0);assert.deepEqual(ready(c).turns,[]);
 assert.equal(readdirSync(dir).filter(n=>n.startsWith('commit-')).length,0);
 // Explicit identical reconciliation with same mutation can use exact sidecar.
 committed(appendStoredTurnMessage(c,q,m));assert.equal(ready(c).turns[0].user.metadata.displayName,'鱼玖');
}));
test('AIUX02-S05 lost body receipt recovered by actual commit; uncertain terminal cannot override real reply',()=>fixture(c=>{
 const a=putUser(c),q=req(a.receipt.digest,'assistant','reply'),m=assistant(q,a.receipt,a.m.turnId);let attempts=0;
 const port={...nativePort,publishNoReplace:(parent,h,name)=>{
  native.publishNoReplace(parent,h,name);if(name.startsWith('commit-')){attempts++;throw fail();}return true;
 },discardStagedFile:()=>assert.fail('no discard after publication')};
 assert.equal(appendStoredTurnMessage({...c,port},q,m).status,'unknown');assert.equal(attempts,1);
 committed(writeStoredTurnTerminal(c,a.receipt.digest,term(a.m.turnId,'unconfirmed')));
 assert.equal(ready(c).turns[0].status,'completed');
 assert.equal(appendStoredTurnMessage(c,q,m).status,'duplicate');
}));
test('AIUX02-S06 authorization denied, revoked before body, and revoked during metadata read fail closed',()=>fixture((c,dir)=>{
 const denied={...c,port:new Proxy({}, {get(){assert.fail('denied native access');}}),authorized:()=>false};
 const q=req(null,'user','denied'),m=user(q);
 assert.equal(appendStoredTurnMessage(denied,q,m).status,'unavailable');assert.equal(readStoredTurns(denied).status,'unavailable');
 assert.equal(writeStoredTurnTerminal(denied,'a'.repeat(64),term(m.turnId)).status,'unavailable');
 let allow=true;
 const port={...nativePort,publishNoReplace:(p,h,name)=>{const ok=native.publishNoReplace(p,h,name);if(name.startsWith('turn-message-'))allow=false;return ok;}};
 assert.equal(appendStoredTurnMessage({...c,port,authorized:()=>allow},q,m).status,'unknown');
 assert.equal(readStoredSession(c).revision,0);
 committed(appendStoredTurnMessage(c,q,m));allow=true;
 const reader={...nativePort,readFile:(p,name,max)=>{const b=native.readFile(p,name,max);if(name.startsWith('turn-message-'))allow=false;return b;}};
 assert.equal(readStoredTurns({...c,port:reader,authorized:()=>allow}).status,'unavailable');
 assert.equal(readdirSync(dir).filter(n=>n.startsWith('commit-')).length,1);
}));
test('AIUX02-S07 foreign/corrupt/hardlinked metadata never removes V1 content or overwrites foreign bytes',()=>fixture((c,dir)=>{
 const a=putUser(c),q=req(a.receipt.digest,'assistant','reply'),b=committed(appendStoredTurnMessage(c,q,assistant(q,a.receipt,a.m.turnId)));
 const first=join(dir,messageMetadataName(a.receipt.digest)),second=join(dir,messageMetadataName(b.digest));
 writeFileSync(second,readFileSync(first));
 assert.deepEqual(ready(c).turns.map(t=>t.status),['unknown','unknown']);
 const copy=readFileSync(second);
 assert.equal(appendStoredTurnMessage(c,q,assistant(q,a.receipt,a.m.turnId)).status,'conflict');assert.deepEqual(readFileSync(second),copy);
 rmSync(first);const foreign=join(dir,'foreign');writeFileSync(foreign,'FOREIGN');linkSync(foreign,first);
 const r=ready(c);assert.equal(r.turns[0].user.metadataState,'unavailable');
 assert.deepEqual(readStoredSession(c).messages,[a.r.message,q.message]);assert.equal(readFileSync(foreign,'utf8'),'FOREIGN');
}));
test('AIUX02-S08 stale head, duplicate turn, orphan terminal and wrong assistant cannot publish',()=>fixture((c,dir)=>{
 const a=putUser(c),stale=req(null,'user','stale'),dup=req(a.receipt.digest,'user','duplicate turn'),bad=req(a.receipt.digest,'assistant','wrong');
 const before=readdirSync(dir);
 assert.equal(appendStoredTurnMessage(c,stale,user(stale)).status,'conflict');
 assert.equal(appendStoredTurnMessage(c,dup,user(dup,a.m.turnId)).status,'conflict');
 assert.equal(appendStoredTurnMessage(c,bad,assistant(bad,a.receipt,randomUUID())).status,'conflict');
 assert.equal(writeStoredTurnTerminal(c,'f'.repeat(64),term(a.m.turnId)).status,'conflict');
 assert.deepEqual(readdirSync(dir),before);
}));
test('AIUX02-S09 corrupted V1 chain still fails closed; no sidecar reads',()=>fixture((c,dir)=>{
 const a=putUser(c);writeFileSync(join(dir,'commit-000001.json'),'CORRUPT');
 const port={...nativePort,readFile:(p,n,m)=>{assert.ok(!n.startsWith('turn-'));return native.readFile(p,n,m);}};
 assert.equal(readStoredTurns({...c,port}).status,'conflict');
 assert.equal(appendStoredTurnMessage(c,req(a.receipt.digest,'user','no'),a.m).status,'conflict');
}));
test('AIUX02-S10 real pre-change V1 source reads and writes mixed history without rewriting old bytes',async()=>{
 const dir=mkdtempSync(join(root,'ws-aiux02-old-source-'));
 try{
  const old='2cfddbd806a13b79d66fcccbb41347e8efbf8ab5';
  for(const file of ['ai-session-store.ts','ai-session-transaction.ts']){
   const bytes=execFileSync('git',['show',old+':packages/storage/'+file],{maxBuffer:1024*1024});writeFileSync(join(dir,file),bytes);
  }
  const oldStore=await import(pathToFileURL(join(dir,'ai-session-store.ts')).href);
  fixture((c,data)=>{
   const legacy=req(null,'user','old first'),l=committed(oldStore.appendStoredSession(c,legacy)),before=readFileSync(join(data,'commit-000001.json'));
   const a=putUser(c,l.digest),q=req(a.receipt.digest,'assistant','new response'),b=committed(appendStoredTurnMessage(c,q,assistant(q,a.receipt,a.m.turnId)));
   const files=readdirSync(data),original=new Map(files.map(f=>[f,readFileSync(join(data,f))]));
   assert.deepEqual(oldStore.readStoredSession(c).messages,[legacy.message,a.r.message,q.message]);
   const rollback=req(b.digest,'user','old after rollback');committed(oldStore.appendStoredSession(c,rollback));
   assert.deepEqual(readFileSync(join(data,'commit-000001.json')),before);
   for(const [f,bytes] of original)assert.deepEqual(readFileSync(join(data,f)),bytes);
   assert.deepEqual(ready(c).turns.map(t=>t.status),['legacy','completed','legacy']);
  });
 }finally{rmSync(dir,{recursive:true,force:true});}
});


const runMetrics=()=>({version:1,startedAt:at,endedAt:later,elapsedMs:1000,firstVisibleMs:120,usage:{inputTokens:10,outputTokens:5,totalTokens:15}});
test('AIUX06-S11 actual native sidecar binds exact committed user and assistant and survives fresh handle',()=>fixture((c,dir)=>{
 const a=putUser(c),q=req(a.receipt.digest,'assistant','answer');
 const b=committed(appendStoredTurnMessage(c,q,assistant(q,a.receipt,a.m.turnId)));
 const m=runMetrics(),runId=randomUUID();
 assert.deepEqual(writeStoredRunMetrics(c,a.receipt.digest,a.m.turnId,runId,b.digest,m),{status:'committed'});
 assert.deepEqual(writeStoredRunMetrics(c,a.receipt.digest,a.m.turnId,runId,b.digest,m),{status:'duplicate'});
 assert.equal(readdirSync(dir).filter(x=>x.startsWith('turn-metrics-')).length,1);
 const h=native.openDirectory(dir);
 try{
  const turns=ready({...c,parent:h}).turns;
  assert.equal(turns[0].status,'completed');assert.deepEqual(turns[0].metrics,m);
  assert.equal(turns[0].metricsState,undefined);
 }finally{native.close(h);}
}));
test('AIUX06-S12 failed/cancelled metrics require an already committed terminal and remain distinct',()=>fixture(c=>{
 const a=putUser(c),m=runMetrics(),runId=randomUUID();
 assert.equal(writeStoredRunMetrics(c,a.receipt.digest,a.m.turnId,runId,null,m).status,'conflict');
 committed(writeStoredTurnTerminal(c,a.receipt.digest,term(a.m.turnId,'failed')));
 assert.deepEqual(writeStoredRunMetrics(c,a.receipt.digest,a.m.turnId,runId,null,m),{status:'committed'});
 const b=putUser(c,a.receipt.digest,'cancel question'),cancelMetrics=runMetrics(),cancelRun=randomUUID();
 committed(writeStoredTurnTerminal(c,b.receipt.digest,term(b.m.turnId,'cancelled')));
 committed(writeStoredRunMetrics(c,b.receipt.digest,b.m.turnId,cancelRun,null,cancelMetrics));
 const turns=ready(c).turns;assert.deepEqual(turns.map(x=>x.status),['failed','cancelled']);
 assert.deepEqual(turns[0].metrics,m);assert.deepEqual(turns[1].metrics,cancelMetrics);
}));
test('AIUX06-S13 metrics reject wrong user/turn/assistant, malformed run identity and invalid counters',()=>fixture((c,dir)=>{
 const a=putUser(c),q=req(a.receipt.digest,'assistant','answer');
 const b=committed(appendStoredTurnMessage(c,q,assistant(q,a.receipt,a.m.turnId)));
 const m=runMetrics(),runId=randomUUID();
 assert.equal(writeStoredRunMetrics(c,'f'.repeat(64),a.m.turnId,runId,b.digest,m).status,'conflict');
 assert.equal(writeStoredRunMetrics(c,a.receipt.digest,randomUUID(),runId,b.digest,m).status,'conflict');
 assert.equal(writeStoredRunMetrics(c,a.receipt.digest,a.m.turnId,runId,'e'.repeat(64),m).status,'conflict');
 assert.equal(writeStoredRunMetrics(c,a.receipt.digest,a.m.turnId,'bad',b.digest,m).status,'invalid');
 assert.equal(writeStoredRunMetrics(c,a.receipt.digest,a.m.turnId,runId,b.digest,{...m,elapsedMs:-1}).status,'invalid');
 assert.equal(readdirSync(dir).filter(x=>x.startsWith('turn-metrics-')).length,0);
}));
test('AIUX06-S14 existing metrics are immutable: exact retry duplicate, conflicting rewrite rejected',()=>fixture((c,dir)=>{
 const a=putUser(c),q=req(a.receipt.digest,'assistant','answer');
 const b=committed(appendStoredTurnMessage(c,q,assistant(q,a.receipt,a.m.turnId)));
 const m=runMetrics(),runId=randomUUID();
 committed(writeStoredRunMetrics(c,a.receipt.digest,a.m.turnId,runId,b.digest,m));
 const name=runMetricsName(a.receipt.digest),before=readFileSync(join(dir,name));
 assert.equal(writeStoredRunMetrics(c,a.receipt.digest,a.m.turnId,runId,b.digest,{...m,elapsedMs:999}).status,'conflict');
 assert.deepEqual(readFileSync(join(dir,name)),before);
 assert.deepEqual(ready(c).turns[0].metrics,m);
}));
test('AIUX06-S15 corrupt metrics sidecar is marked invalid and never changes committed V1 content',()=>fixture((c,dir)=>{
 const a=putUser(c),q=req(a.receipt.digest,'assistant','answer');
 const b=committed(appendStoredTurnMessage(c,q,assistant(q,a.receipt,a.m.turnId)));
 committed(writeStoredRunMetrics(c,a.receipt.digest,a.m.turnId,randomUUID(),b.digest,runMetrics()));
 writeFileSync(join(dir,runMetricsName(a.receipt.digest)),'{corrupt');
 const turns=ready(c).turns;
 assert.equal(turns[0].status,'completed');assert.equal(turns[0].metrics,undefined);assert.equal(turns[0].metricsState,'invalid');
 assert.deepEqual(readStoredSession(c).messages,[a.r.message,q.message]);
}));
test('AIUX06-S16 revoked authority prevents metrics write and read without exposing data',()=>fixture(c=>{
 const a=putUser(c),q=req(a.receipt.digest,'assistant','answer');
 const b=committed(appendStoredTurnMessage(c,q,assistant(q,a.receipt,a.m.turnId)));
 const denied={...c,authorized:()=>false};
 assert.equal(writeStoredRunMetrics(denied,a.receipt.digest,a.m.turnId,randomUUID(),b.digest,runMetrics()).status,'unavailable');
 assert.equal(readStoredTurns(denied).status,'unavailable');
 assert.equal(ready(c).turns[0].metrics,undefined);
}));
