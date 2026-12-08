import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createRequire} from 'node:module';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,mkdirSync,realpathSync,rmSync,writeFileSync,readFileSync,readdirSync,lstatSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {runOwnedSession} from '../../apps/server/src/ai-owned-session.ts';
import {createPermissionService} from '../../packages/permission/index.ts';
const require=createRequire(import.meta.url);
const native=require(resolve('packages/storage/native/windows/build/Release/ai_session_native.node'));
const temp=realpathSync.native(tmpdir());
function identity(path){
 const s=lstatSync(path,{bigint:true});
 return {token:s.dev+':'+s.ino+':'+s.birthtimeNs,encoded:'wsid1:'+s.dev+':'+s.ino};
}
async function fixture(fn){
 const root=mkdtempSync(join(temp,'ws-ai-host-')),owner=join(root,'.weavespace'),ai=join(owner,'ai'),sessions=join(ai,'sessions');
 const projectId='p-test',sessionId=randomUUID(),projectDataId=randomUUID(),dir=join(sessions,sessionId);
 try{
  mkdirSync(dir,{recursive:true});
  const binding={projectId,sessionId,projectDataId,rootToken:identity(root).token,ownerToken:identity(owner).token,
    namespaceToken:identity(ai).token,sessionsToken:identity(sessions).token,sessionToken:identity(dir).token};
  writeFileSync(join(owner,'.ws-internal'),JSON.stringify({magic:'weavespace-internal-trash-v1',identity:identity(owner).encoded,createdAt:new Date().toISOString()}));
  writeFileSync(join(owner,'.gitignore'),'*\n');
  writeFileSync(join(ai,'.ws-ai-owner'),JSON.stringify({magic:'weavespace-ai-owner-v1',version:1,ownerIdentity:identity(owner).encoded,namespaceIdentity:identity(ai).encoded,rootToken:binding.rootToken,projectDataId}));
  writeFileSync(join(ai,'.ws-ai-sessions'),JSON.stringify({magic:'weavespace-ai-sessions-v1',version:1,rootToken:binding.rootToken,projectDataId,namespaceToken:binding.namespaceToken,sessionsToken:binding.sessionsToken}));
  writeFileSync(join(dir,'.ws-ai-session'),JSON.stringify({magic:'weavespace-ai-session-v1',version:1,rootToken:binding.rootToken,projectDataId,sessionId,ownerToken:binding.ownerToken,namespaceToken:binding.namespaceToken,sessionsToken:binding.sessionsToken,sessionToken:binding.sessionToken}));
  const handle={projectId,rootToken:binding.rootToken,canonicalRoot:root,providerId:'provider-test'};
  const actorId='host-test',permission=createPermissionService(['read','write'].map(action=>({actorId,action,scope:'',providerId:handle.providerId})));
  let inDisk=false,admissions=0;
  const runtime={withDiskOp:async(id,work)=>{assert.equal(id,projectId);assert.equal(inDisk,false);inDisk=true;admissions++;try{return await work();}finally{inDisk=false;}},
   assertUsable:id=>{assert.equal(id,projectId);assert.equal(inDisk,true);return handle;}};
  const deps={runtime,permission,actorId,native,resolveBinding:(p,s)=>p===projectId&&s===sessionId?binding:null};
  const run=(op,d=deps)=>runOwnedSession(d,projectId,sessionId,op);
  await fn({root,owner,ai,dir,binding,handle,deps,run,permission,actorId,admissions:()=>admissions});
  assert.equal(inDisk,false);
 }finally{rmSync(root,{recursive:true,force:true});}
}
const append=()=>({kind:'append',request:{mutationId:randomUUID(),expectedHead:null,message:{role:'user',content:'hello'}}});
test('H01 real owner markers + exact identity + Host grant enable bounded read/append',async()=>fixture(async f=>{
 assert.equal((await f.run({kind:'read'})).status,'ready');
 const q=append();assert.equal((await f.run(q)).status,'committed');
 assert.deepEqual((await f.run({kind:'read'})).messages,[q.request.message]);
 assert.deepEqual(readdirSync(f.dir),['.ws-ai-session','commit-000001.json']);
}));
test('H02 missing explicit session grant rejects before disk admission',async()=>fixture(async f=>{
 const d={...f.deps,resolveBinding:()=>null,native:new Proxy({},{get(){assert.fail('native touched');}})};
 assert.equal((await f.run({kind:'read'},d)).status,'unavailable');assert.equal(f.admissions(),0);
}));
test('H03 provider-specific write grant required; read remains available',async()=>fixture(async f=>{
 f.permission.revoke({actorId:f.actorId,action:'write',scope:'',providerId:f.handle.providerId});
 assert.equal((await f.run(append())).status,'unavailable');assert.deepEqual(readdirSync(f.dir),['.ws-ai-session']);
 assert.equal((await f.run({kind:'read'})).status,'ready');
}));
test('H04 altered owner receipt refuses reads and writes without changing marker',async()=>fixture(async f=>{
 const file=join(f.ai,'.ws-ai-owner');writeFileSync(file,'FOREIGN');
 assert.equal((await f.run({kind:'read'})).status,'unavailable');assert.equal((await f.run(append())).status,'unavailable');
 assert.equal(readFileSync(file,'utf8'),'FOREIGN');assert.deepEqual(readdirSync(f.dir),['.ws-ai-session']);
}));
test('H05 session identity mismatch rejects even at same path',async()=>fixture(async f=>{
 const d={...f.deps,resolveBinding:()=>({...f.binding,sessionToken:f.binding.ownerToken})};
 assert.equal((await f.run(append(),d)).status,'unavailable');assert.deepEqual(readdirSync(f.dir),['.ws-ai-session']);
}));
test('H06 revocation after staging prevents publication',async()=>fixture(async f=>{
 let allowed=true;
 const d={...f.deps,resolveBinding:()=>allowed?f.binding:null,native:{openDirectory:native.openDirectory,openChildDirectory:native.openChildDirectory,getInfo:native.getInfo,readFile:native.readFile,
 createFile:(...a)=>{const h=native.createFile(...a);allowed=false;return h;},publishNoReplace:native.publishNoReplace,discardStagedFile:native.discardStagedFile,close:native.close}};
 assert.equal((await f.run(append(),d)).status,'unavailable');assert.deepEqual(readdirSync(f.dir),['.ws-ai-session']);
}));

test('H07 corrupt durable session receipt rejects direct adapter even with correct binding',async()=>fixture(async f=>{
 const file=join(f.dir,'.ws-ai-session');writeFileSync(file,'FOREIGN');
 assert.equal((await f.run({kind:'read'})).status,'unavailable');assert.equal((await f.run(append())).status,'unavailable');
 assert.equal(readFileSync(file,'utf8'),'FOREIGN');assert.deepEqual(readdirSync(f.dir),['.ws-ai-session']);
}));
