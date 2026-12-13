import assert from 'node:assert/strict';
import {test} from 'node:test';
import {pngFixture} from './helpers/ai-image-fixture.mjs';
import {createRequire} from 'node:module';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,mkdirSync,realpathSync,rmSync,writeFileSync,readFileSync,lstatSync,readdirSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {createProjectSessionService} from '../../apps/server/src/ai-project-session-service.ts';
import {createPermissionService} from '../../packages/permission/index.ts';
const native=createRequire(import.meta.url)(resolve('packages/storage/native/windows/build/Release/ai_session_native.node'));
const temp=realpathSync.native(tmpdir());
async function fixture(fn){
 const root=mkdtempSync(join(temp,'ws-ai-project-service-')),owner=join(root,'.weavespace');
 try{
  const p='p-test',sessionId=randomUUID(),actorId='host-test',s=lstatSync(root,{bigint:true});
  const handle={projectId:p,rootToken:s.dev+':'+s.ino+':'+s.birthtimeNs,canonicalRoot:root,providerId:'provider-test'};
  const permission=createPermissionService(['read','write'].map(action=>({actorId,action,scope:'',providerId:handle.providerId})));
  let active=false,admissions=0,allowed=true;
  const runtime={withDiskOp:async(id,work)=>{assert.equal(id,p);assert.equal(active,false);active=true;admissions++;try{return await work();}finally{active=false;}},
    assertUsable:id=>{assert.equal(id,p);assert.equal(active,true);return handle;}};
  const deps={runtime,permission,actorId,native,allow:(id)=>allowed&&id===p};
  const service=createProjectSessionService(deps);
  await fn({root,owner,p,sessionId,service,deps,deny:()=>{allowed=false;},admissions:()=>admissions});
 }finally{rmSync(root,{recursive:true,force:true});}
}
const request=()=>({mutationId:randomUUID(),expectedHead:null,message:{role:'user',content:'hello'}});
test('P01 fresh project can create, append, reopen without initializing trash',async()=>fixture(async f=>{
 const a=await f.service.create(f.p,f.sessionId,null);assert.equal(a.status,'ready');
 assert.equal(readFileSync(join(f.owner,'.gitignore'),'utf8'),'*\n');
 assert.equal(existsSync(join(f.owner,'trash')),false);
 const q=request();assert.equal((await f.service.append(a.ref,q)).status,'committed');
 const reopened=createProjectSessionService(f.deps);
 assert.deepEqual((await reopened.read(a.ref)).messages,[q.message]);
 const b=await reopened.create(f.p,randomUUID(),a.ref.projectDataId);assert.equal(b.status,'ready');
 assert.deepEqual((await reopened.read(b.ref)).messages,[]);
 assert.deepEqual((await reopened.read(a.ref)).messages,[q.message]);
}));
test('P02 foreign owner is not adopted or overwritten',async()=>fixture(async f=>{
 mkdirSync(f.owner);writeFileSync(join(f.owner,'sentinel'),'FOREIGN');
 assert.equal((await f.service.create(f.p,f.sessionId,null)).status,'unavailable');
 assert.deepEqual(readdirSync(f.owner),['sentinel']);assert.equal(readFileSync(join(f.owner,'sentinel'),'utf8'),'FOREIGN');
}));
test('P03 revoked session policy denies without disk admission',async()=>fixture(async f=>{
 const a=await f.service.create(f.p,f.sessionId,null);assert.equal(a.status,'ready');const n=f.admissions();f.deny();
 assert.equal((await f.service.read(a.ref)).status,'unavailable');assert.equal((await f.service.append(a.ref,request())).status,'unavailable');
 assert.equal((await f.service.create(f.p,randomUUID(),a.ref.projectDataId)).status,'unavailable');assert.equal(f.admissions(),n);
}));
test('P04 wrong projectDataId and corrupted session receipt deny after restart',async()=>fixture(async f=>{
 const a=await f.service.create(f.p,f.sessionId,null);assert.equal(a.status,'ready');
 const q=request();assert.equal((await f.service.append(a.ref,q)).status,'committed');
 assert.equal((await f.service.read({...a.ref,projectDataId:randomUUID()})).status,'unavailable');
 const marker=join(f.owner,'ai','sessions',f.sessionId,'.ws-ai-session');
 writeFileSync(marker,'FOREIGN');const s=createProjectSessionService(f.deps);
 assert.equal((await s.read(a.ref)).status,'unavailable');assert.equal((await s.append(a.ref,request())).status,'unavailable');
 assert.equal(readFileSync(marker,'utf8'),'FOREIGN');
}));

test('P05 actual owned project service writes and reopens per-turn usage sidecar',async()=>fixture(async f=>{
 const created=await f.service.create(f.p,f.sessionId,null);assert.equal(created.status,'ready');
 const ref=created.ref,turnId=randomUUID(),runId=randomUUID(),model={profileId:'model-main',label:'Main',wireModel:'wire-main'};
 const at='2026-12-13T01:00:00.000Z',later='2026-12-13T01:00:01.000Z';
 const userRequest={mutationId:randomUUID(),expectedHead:null,message:{role:'user',content:'hello'}};
 const userMetadata={turnId,role:'user',displayName:'Tester',model,at,chars:5};
 const user=await f.service.appendTurn(ref,userRequest,userMetadata,()=>true);assert.equal(user.status,'committed');
 const assistantRequest={mutationId:randomUUID(),expectedHead:user.digest,message:{role:'assistant',content:'world'}};
 const assistantMetadata={turnId,role:'assistant',userDigest:user.digest,model,at:later,chars:5};
 const assistant=await f.service.appendTurn(ref,assistantRequest,assistantMetadata,()=>true);assert.equal(assistant.status,'committed');
 const metrics={version:1,startedAt:at,endedAt:later,elapsedMs:1000,firstVisibleMs:120,usage:{inputTokens:10,outputTokens:5,totalTokens:15}};
 assert.deepEqual(await f.service.writeRunMetrics(ref,user.digest,turnId,runId,assistant.digest,metrics,()=>true),{status:'committed'});
 const reopened=createProjectSessionService(f.deps),history=await reopened.readTurns(ref,()=>true);
 assert.equal(history.status,'ready');assert.equal(history.turns[0].status,'completed');assert.deepEqual(history.turns[0].metrics,metrics);
 assert.ok(readdirSync(join(f.owner,'ai','sessions',f.sessionId)).some(x=>x.startsWith('turn-metrics-')));
}));

test('P06 image chunks use actual owned native namespace, survive reopening and fail on missing or foreign scope',async()=>fixture(async f=>{
 const created=await f.service.create(f.p,f.sessionId,null);assert.equal(created.status,'ready');
 const ref=created.ref,request={mutationId:randomUUID(),expectedHead:null,message:{role:'user',content:''}};
 const metadata={turnId:randomUUID(),role:'user',displayName:'Tester',model:{profileId:'vision',label:'Vision',wireModel:'vision'},at:'2026-12-13T00:00:00.000Z',chars:0};
 const image=pngFixture(400,420,0x42);assert.ok(image.length>256*1024&&image.length<=512*1024);
 const result=await f.service.appendImageTurn(ref,request,metadata,[{mimeType:'image/png',data:image}],()=>true);
 assert.equal(result.status,'committed');
 const s=createProjectSessionService(f.deps);
 const history=await s.readTurns(ref,()=>true);assert.equal(history.status,'ready');assert.equal(history.turns[0].user.commit.message.images[0].bytes,image.length);
 const restored=await s.readTurnImages(ref,1,()=>true);assert.equal(restored.status,'ready');assert.deepEqual(restored.images[0].data,image);
 assert.equal((await s.readTurnImages({...ref,projectDataId:randomUUID()},1,()=>true)).status,'unavailable');
 const other=await s.create(f.p,randomUUID(),ref.projectDataId);assert.equal(other.status,'ready');
 assert.equal((await s.readTurnImages(other.ref,1,()=>true)).status,'invalid');
 assert.equal((await s.readTurnImages(ref,1,()=>false)).status,'unavailable');
 const dir=join(f.owner,'ai','sessions',f.sessionId),chunks=readdirSync(dir).filter(x=>x.startsWith('image-'));
 assert.equal(chunks.length,2);
 rmSync(join(dir,chunks[0]));
 assert.deepEqual(await s.readTurnImages(ref,1,()=>true),{status:'missing'});
 assert.equal((await s.read(ref)).messages[0].images.length,1);
}));
