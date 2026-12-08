import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createRequire} from 'node:module';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,mkdirSync,realpathSync,rmSync,writeFileSync,readFileSync,readdirSync,lstatSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {provisionOwnedSession} from '../../apps/server/src/ai-session-provision.ts';
import {runOwnedSession} from '../../apps/server/src/ai-owned-session.ts';
import {createPermissionService} from '../../packages/permission/index.ts';
const native=createRequire(import.meta.url)(resolve('packages/storage/native/windows/build/Release/ai_session_native.node'));
const temp=realpathSync.native(tmpdir());
function identity(path){const s=lstatSync(path,{bigint:true});return {token:s.dev+':'+s.ino+':'+s.birthtimeNs,encoded:'wsid1:'+s.dev+':'+s.ino};}
async function fixture(fn){
 const root=mkdtempSync(join(temp,'ws-ai-provision-')),owner=join(root,'.weavespace'),ai=join(owner,'ai'),projectId='p-test',sessionId=randomUUID(),actorId='host-test';
 try{
  mkdirSync(owner);
  const marker=JSON.stringify({magic:'weavespace-internal-trash-v1',identity:identity(owner).encoded,createdAt:new Date().toISOString()});
  writeFileSync(join(owner,'.ws-internal'),marker);writeFileSync(join(owner,'.gitignore'),'*\n');
  const handle={projectId,rootToken:identity(root).token,canonicalRoot:root,providerId:'provider-test'};
  const permission=createPermissionService(['read','write'].map(action=>({actorId,action,scope:'',providerId:handle.providerId})));
  let active=false,admissions=0;
  const runtime={withDiskOp:async(id,work)=>{assert.equal(id,projectId);assert.equal(active,false);active=true;admissions++;try{return await work();}finally{active=false;}},
  assertUsable:id=>{assert.equal(id,projectId);assert.equal(active,true);return handle;}};
  const deps={runtime,permission,actorId,native,allow:()=>true};
  const init={kind:'initialize',sessionId,expectedProjectDataId:null};
  const run=(req=init,d=deps)=>provisionOwnedSession(d,projectId,req);
  await fn({root,owner,ai,projectId,sessionId,handle,permission,actorId,deps,run,init,admissions:()=>admissions});
  assert.equal(readFileSync(join(owner,'.ws-internal'),'utf8'),marker);
 }finally{rmSync(root,{recursive:true,force:true});}
}
test('B01 first provision creates durable receipts; restart resolution enables real append',async()=>fixture(async f=>{
 const a=await f.run();assert.equal(a.status,'ready');
 const req={kind:'resolve',sessionId:f.sessionId,expectedProjectDataId:a.binding.projectDataId};
 const b=await f.run(req);assert.deepEqual(b,a);
 const deps={...f.deps,resolveBinding:()=>b.binding};
 const op={kind:'append',request:{mutationId:randomUUID(),expectedHead:null,message:{role:'user',content:'persisted'}}};
 assert.equal((await runOwnedSession(deps,f.projectId,f.sessionId,op)).status,'committed');
 assert.deepEqual((await runOwnedSession(deps,f.projectId,f.sessionId,{kind:'read'})).messages,[op.request.message]);
 const secondId=randomUUID();const c=await f.run({kind:'initialize',sessionId:secondId,expectedProjectDataId:a.binding.projectDataId});
 assert.equal(c.status,'ready');assert.equal(c.binding.projectDataId,a.binding.projectDataId);
 assert.notEqual(c.binding.sessionToken,a.binding.sessionToken);
}));
test('B02 foreign existing AI directory is not adopted or modified',async()=>fixture(async f=>{
 mkdirSync(f.ai);writeFileSync(join(f.ai,'sentinel'),'FOREIGN');
 assert.equal((await f.run()).status,'unknown');assert.deepEqual(readdirSync(f.ai),['sentinel']);
 assert.equal(readFileSync(join(f.ai,'sentinel'),'utf8'),'FOREIGN');
}));
test('B03 no explicit authorization or write grant means no initialization',async()=>fixture(async f=>{
 assert.equal((await f.run(f.init,{...f.deps,allow:()=>false})).status,'unavailable');assert.equal(f.admissions(),0);
 f.permission.revoke({actorId:f.actorId,action:'write',scope:'',providerId:f.handle.providerId});
 assert.equal((await f.run()).status,'unavailable');assert.equal(existsSync(f.ai),false);
}));
test('B04 partial or corrupt session receipt is never silently repaired',async()=>fixture(async f=>{
 const a=await f.run();assert.equal(a.status,'ready');
 const path=join(f.ai,'sessions',f.sessionId,'.ws-ai-session');writeFileSync(path,'FOREIGN');
 assert.equal((await f.run({kind:'resolve',sessionId:f.sessionId,expectedProjectDataId:a.binding.projectDataId})).status,'unavailable');
 assert.equal(readFileSync(path,'utf8'),'FOREIGN');
}));
test('B05 wrong projectDataId denies resolution and creation',async()=>fixture(async f=>{
 const a=await f.run();assert.equal(a.status,'ready');const wrong=randomUUID();
 assert.equal((await f.run({kind:'resolve',sessionId:f.sessionId,expectedProjectDataId:wrong})).status,'unavailable');
 assert.equal((await f.run({kind:'initialize',sessionId:randomUUID(),expectedProjectDataId:wrong})).status,'unavailable');
 assert.deepEqual(readdirSync(join(f.ai,'sessions')),[f.sessionId]);
}));
