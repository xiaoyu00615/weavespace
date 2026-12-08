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
