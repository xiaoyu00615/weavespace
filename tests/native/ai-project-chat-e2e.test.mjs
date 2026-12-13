import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createRequire} from 'node:module';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,realpathSync,rmSync,lstatSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {createProjectSessionService} from '../../apps/server/src/ai-project-session-service.ts';
import {createPermissionService} from '../../packages/permission/index.ts';
import {createModelService} from '../../packages/ai/model-service.ts';
import {createProjectChatRuntime} from '../../packages/ai/project-chat-runtime.ts';
const native=createRequire(import.meta.url)(resolve('packages/storage/native/windows/build/Release/ai_session_native.node'));
const temp=realpathSync.native(tmpdir());
async function fixture(fn){
 const root=mkdtempSync(join(temp,'ws-ai-chat-e2e-'));
 try{
  const projectId='p-e2e',sessionId=randomUUID(),actorId='host-e2e',s=lstatSync(root,{bigint:true});
  const handle={projectId,rootToken:s.dev+':'+s.ino+':'+s.birthtimeNs,canonicalRoot:root,providerId:'provider-e2e'};
  const permission=createPermissionService(['read','write'].map(action=>({actorId,action,scope:'',providerId:handle.providerId})));
  const runtime={withDiskOp:async(id,work)=>{assert.equal(id,projectId);return work();},assertUsable:id=>{assert.equal(id,projectId);return handle;}};
  const deps={runtime,permission,actorId,native,allow:id=>id===projectId};
  const sessions=createProjectSessionService(deps),created=await sessions.create(projectId,sessionId,null);
  assert.equal(created.status,'ready');
  await fn({root,projectId,sessionId,actorId,ref:created.ref,sessions,deps});
 }finally{rmSync(root,{recursive:true,force:true});}
}
function models(adapter,allow=()=>true){
 return createModelService({profiles:[{id:'model',label:'Test',model:'synthetic',adapterId:'test',credentialId:'test'}],
  adapters:new Map([['test',adapter]]),credential:async()=>'synthetic-only-secret',allow});
}
test('E01 real Windows session store + model stream + chat orchestration persist complete turn',async()=>fixture(async f=>{
 const model=models({async *stream(input){assert.equal(input.messages.at(-1).content,'hello');yield 'hello ';yield 'world';}});
 const chat=createProjectChatRuntime({actorId:f.actorId,sessions:f.sessions,models:model}),events=[];
 const result=await chat.send(f.ref,'model','hello',e=>events.push(e));
 assert.equal(result.status,'completed');
 const restored=createProjectSessionService(f.deps);
 const history=await restored.read(f.ref);
 assert.equal(history.status,'ready');
 assert.deepEqual(history.messages,[{role:'user',content:'hello'},{role:'assistant',content:'hello world'}]);
 assert.deepEqual(events.map(e=>e.type),['message-accepted','model','model','model','assistant-committed','model']);
 assert.equal(events.at(-1).event.type,'completed');
}));
test('E02 real session persists user but not fabricated assistant after provider failure',async()=>fixture(async f=>{
 const model=models({async *stream(){yield 'partial';throw Error('synthetic provider failure');}});
 const chat=createProjectChatRuntime({actorId:f.actorId,sessions:f.sessions,models:model});
 const result=await chat.send(f.ref,'model','question',()=>{});
 assert.equal(result.status,'failed');assert.equal(result.stage,'model');
 const history=await f.sessions.read(f.ref);assert.equal(history.status,'ready');
 assert.deepEqual(history.messages,[{role:'user',content:'question'}]);
}));
test('E03 real session cancellation after first delta leaves only user turn',async()=>fixture(async f=>{
 const model=models({async *stream({signal}){yield 'partial';await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));yield 'late';}});
 const chat=createProjectChatRuntime({actorId:f.actorId,sessions:f.sessions,models:model});
 const result=await chat.send(f.ref,'model','cancel me',e=>{
  if(e.type==='model'&&e.event.type==='delta')assert.equal(chat.cancel(e.event.runId),true);
 });
 assert.equal(result.status,'cancelled');
 const history=await f.sessions.read(f.ref);assert.equal(history.status,'ready');
 assert.deepEqual(history.messages,[{role:'user',content:'cancel me'}]);
}));

test('AIUX02-H01 real project owner + model service + metadata survives new service instance',async()=>fixture(async f=>{
 const seen=[];const model=models({async *stream(input){seen.push(input.messages);yield '回答😀';}});
 const chat=createProjectChatRuntime({actorId:f.actorId,sessions:f.sessions,models:model});
 const turnId=randomUUID(),before=Date.now();
 const r=await chat.send(f.ref,'model','你好😀',()=>{},undefined,{turnId,displayName:'  鱼玖  ',permit:()=>true});
 assert.equal(r.status,'completed');
 const restored=createProjectSessionService(f.deps);
 const rows=await restored.readTurns(f.ref,()=>true);
 assert.equal(rows.status,'ready');assert.equal(rows.turns.length,1);
 const t=rows.turns[0];assert.equal(t.status,'completed');assert.equal(t.turnId,turnId);
 assert.equal(t.user.metadata.displayName,'鱼玖');assert.equal(t.user.metadata.chars,3);assert.equal(t.assistant.metadata.chars,3);
 assert.deepEqual(t.assistant.metadata.model,{profileId:'model',label:'Test',wireModel:'synthetic'});
 assert.ok(Date.parse(t.user.metadata.at)>=before&&Date.parse(t.assistant.metadata.at)<=Date.now());
 assert.deepEqual(seen,[[{role:'user',content:'你好😀'}]]);
 assert.deepEqual((await restored.read(f.ref)).messages,[{role:'user',content:'你好😀'},{role:'assistant',content:'回答😀'}]);
 assert.equal((await restored.readTurns({...f.ref,sessionId:randomUUID()},()=>true)).status,'unavailable');
}));
test('AIUX02-H02 failed and cancelled real turns separate; display name fallback',async()=>fixture(async f=>{
 const broken=models({async *stream(){yield 'partial';throw Error('provider failure');}});
 const a=createProjectChatRuntime({actorId:f.actorId,sessions:f.sessions,models:broken});
 assert.equal((await a.send(f.ref,'model','first',()=>{},undefined,{turnId:randomUUID(),displayName:' ',permit:()=>true})).status,'failed');
 const streaming=models({async *stream({signal}){yield 'partial';if(!signal.aborted)await new Promise(r=>signal.addEventListener('abort',r,{once:true}));}});
 const b=createProjectChatRuntime({actorId:f.actorId,sessions:f.sessions,models:streaming});
 const r=await b.send(f.ref,'model','second',e=>{if(e.type==='model'&&e.event.type==='delta')assert.equal(b.cancel(e.event.runId),true);},undefined,{turnId:randomUUID(),displayName:'name',permit:()=>true});
 assert.equal(r.status,'cancelled');
 const rows=await f.sessions.readTurns(f.ref,()=>true);assert.equal(rows.status,'ready');
 assert.deepEqual(rows.turns.map(t=>[t.status,t.user.metadata.displayName]),[['failed','你'],['cancelled','name']]);
 assert.ok(rows.turns.every(t=>!t.assistant));
}));
test('AIUX02-H03 revoked request admission prevents metadata publication and exposure',async()=>fixture(async f=>{
 let permit=true,invoked=0;
 const model=models({async *stream(){invoked++;yield 'x';}});
 const chat=createProjectChatRuntime({actorId:f.actorId,sessions:f.sessions,models:model});
 const r=await chat.send(f.ref,'model','question',e=>{if(e.type==='message-accepted')permit=false;},undefined,{turnId:randomUUID(),displayName:'name',permit:()=>permit});
 assert.equal(r.status,'unavailable');assert.equal(invoked,0);
 assert.equal((await f.sessions.readTurns(f.ref,()=>false)).status,'unavailable');
 const rows=await f.sessions.readTurns(f.ref,()=>true);assert.equal(rows.status,'ready');assert.deepEqual(rows.turns.map(t=>t.status),['unknown']);
 assert.equal((await chat.send(f.ref,'model','denied',()=>{},undefined,{turnId:randomUUID(),displayName:'name',permit:()=>false})).status,'unavailable');
 assert.equal((await f.sessions.read(f.ref)).messages.length,1);
}));
test('AIUX02-H04 invalid display and unavailable actual model reject before append',async()=>fixture(async f=>{
 const model=models({async *stream(){assert.fail('unexpected model');}});
 const chat=createProjectChatRuntime({actorId:f.actorId,sessions:f.sessions,models:model});
 for(const displayName of ['x'.repeat(65),'bad\nname','bad\ud800']){
  assert.equal((await chat.send(f.ref,'model','x',()=>{},undefined,{turnId:randomUUID(),displayName,permit:()=>true})).status,'invalid');
 }
 assert.equal((await chat.send(f.ref,'missing','x',()=>{},undefined,{turnId:randomUUID(),displayName:'name',permit:()=>true})).status,'unavailable');
 assert.equal((await f.sessions.read(f.ref)).messages.length,0);
}));
test('AIUX02-H05 actual model snapshot changes only for later requests; old path still works',async()=>fixture(async f=>{
 const make=(label,wire)=>createModelService({profiles:[{id:'model',label,model:wire,adapterId:'test',credentialId:'test'}],adapters:new Map([['test',{async *stream(){yield 'answer';}}]]),credential:async()=>'synthetic',allow:()=>true});
 const a=createProjectChatRuntime({actorId:f.actorId,sessions:f.sessions,models:make('First','model-a')});
 const b=createProjectChatRuntime({actorId:f.actorId,sessions:f.sessions,models:make('Second','model-b')});
 assert.equal((await a.send(f.ref,'model','one',()=>{},undefined,{turnId:randomUUID(),displayName:'Old',permit:()=>true})).status,'completed');
 assert.equal((await b.send(f.ref,'model','two',()=>{},undefined,{turnId:randomUUID(),displayName:'New',permit:()=>true})).status,'completed');
 assert.equal((await b.send(f.ref,'model','legacy',()=>{})).status,'completed');
 const r=await f.sessions.readTurns(f.ref,()=>true);
 assert.deepEqual(r.turns.map(t=>[t.status,t.user?.metadata?.displayName,t.assistant?.metadata?.model.wireModel]),[['completed','Old','model-a'],['completed','New','model-b'],['legacy',undefined,undefined],['legacy',undefined,undefined]]);
}));
