import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createRequire} from 'node:module';
import {mkdtempSync,realpathSync,rmSync,mkdirSync,writeFileSync,readdirSync,existsSync,symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {createShellServer} from '../../apps/server/src/server.ts';
import {createProjectRuntime} from '../../apps/server/src/project-runtime.ts';
import {inspectProjectRoot} from '../../packages/project-registry/index.ts';
import {readAiStartup} from '../../apps/server/src/ai-startup.ts';
const native=createRequire(import.meta.url)(resolve('packages/storage/native/windows/build/Release/ai_session_native.node'));
const temp=realpathSync.native(tmpdir());
const api='/api/extensions/ai/';
function entry(projectId,rootDir){
 const r=inspectProjectRoot(rootDir);assert.equal(r.status,'READY');
 return {projectId,name:projectId,rootDir,canonicalRoot:r.canonicalRoot,rootToken:r.rootToken,grantedAt:new Date().toISOString(),grantSource:'os-dialog'};
}
async function fixture(fn){
 const base=mkdtempSync(join(temp,'ws-ai-host-registration-'));let server,runtime;
 try{
  const a=join(base,'a'),b=join(base,'b');mkdirSync(a);mkdirSync(b);
  writeFileSync(join(a,'doc.md'),'original');
  const A=entry('project-a',a),B=entry('project-b',b);
  const store={durability:'memory',load:()=>[A,B],async commitAdd(){throw Error('unexpected');},async commitRename(){throw Error('unexpected');},async commitRevoke(){}};
  const config={version:1,projects:[{projectId:A.projectId,rootToken:A.rootToken}],catalog:[]};
  let token;
  async function start(raw=JSON.stringify(config)){
   server=await createShellServer({port:0,managed:{create:deps=>(runtime=createProjectRuntime({...deps,store,grantSource:'os-dialog',allowEphemeralRevocation:true}))},createLocalExtension:readAiStartup(raw)});
   token=(await (await fetch(server.url+'/api/session-token')).json()).token;assert.ok(token);
  }
  async function post(action,body,options={}){
   const res=await fetch(server.url+api+action,{method:'POST',headers:{'content-type':'application/json',...(options.token===false?{}:{'x-ws-token':token}),...(options.origin===false?{}:{origin:options.origin??server.url})},body:JSON.stringify(body)});
   return {status:res.status,body:await res.json()};
  }
  await start();
  await fn({a,b,A,B,config,post,get runtime(){return runtime;},async restart(raw){await server.close();await start(raw);}});
 }finally{if(server)await server.close();rmSync(base,{recursive:true,force:true});}
}
test('R01 native enumeration is repeatable, handle-bound and bounded',()=>{
 const dir=mkdtempSync(join(temp,'ws-ai-list-native-'));let h;
 try{
  mkdirSync(join(dir,'one'));writeFileSync(join(dir,'two'),'test');h=native.openDirectory(dir);
  assert.deepEqual(native.listNames(h).sort(),['one','two']);assert.deepEqual(native.listNames(h).sort(),['one','two']);
  for(let i=0;i<255;i++)writeFileSync(join(dir,'x'+i),'x');
  assert.throws(()=>native.listNames(h),{code:'ERR_SIZE_LIMIT'});
  native.close(h);assert.throws(()=>native.listNames(h),{code:'ERR_HANDLE_CLOSED'});h=undefined;
 }finally{if(h)native.close(h);rmSync(dir,{recursive:true,force:true});}
});
test('R02 real Host creates isolated sessions and discovers them after restart',async()=>fixture(async f=>{
 const q={projectId:f.A.projectId};
 assert.deepEqual(await f.post('list',q),{status:200,body:{status:'ready',projectDataId:null,sessionIds:[]}});
 assert.equal(existsSync(join(f.a,'.weavespace')),false);
 const a=await f.post('create',q),b=await f.post('create',q);assert.equal(a.status,200);assert.equal(b.status,200);
 assert.equal(a.body.ref.projectDataId,b.body.ref.projectDataId);
 assert.notEqual(a.body.ref.sessionId,b.body.ref.sessionId);
 await f.restart();
 const list=await f.post('list',q);assert.equal(list.status,200);
 assert.deepEqual(list.body.sessionIds,[a.body.ref.sessionId,b.body.ref.sessionId].sort());
 assert.equal(list.body.projectDataId,a.body.ref.projectDataId);
 const read=await f.post('read',a.body.ref);assert.equal(read.status,200);assert.deepEqual(read.body.messages,[]);
 assert.equal((await f.post('read',{...a.body.ref,projectDataId:randomUUID()})).status,403);
 assert.equal((await f.post('list',{projectId:f.B.projectId})).status,403);
 assert.equal(existsSync(join(f.b,'.weavespace')),false);
}));
test('R03 token, Origin, shape and explicit project grant fail before disk creation',async()=>fixture(async f=>{
 const q={projectId:f.A.projectId};
 for(const opts of [{token:false},{origin:false},{origin:'https://other.example'}])assert.equal((await f.post('create',q,opts)).status,403);
 assert.equal((await f.post('create',{...q,actorId:'fake'})).status,400);
 assert.equal((await f.post('create',{...q,sessionId:randomUUID()})).status,400);
 assert.equal((await f.post('create',{projectId:f.B.projectId})).status,403);
 assert.equal(existsSync(join(f.a,'.weavespace')),false);
 await f.restart(JSON.stringify({...f.config,projects:[{projectId:f.A.projectId,rootToken:'1:2:3'}]}));
 assert.equal((await f.post('create',q)).status,403);assert.equal(existsSync(join(f.a,'.weavespace')),false);
}));
test('R04 foreign namespace and partial session receipts are not adopted',async()=>fixture(async f=>{
 const q={projectId:f.A.projectId};
 const a=await f.post('create',q);assert.equal(a.status,200);
 const sessions=join(f.a,'.weavespace','ai','sessions');
 const orphan=join(sessions,randomUUID());mkdirSync(orphan);writeFileSync(join(orphan,'sentinel'),'foreign');
 assert.equal((await f.post('list',q)).status,403);assert.equal((await f.post('create',q)).status,403);
 assert.deepEqual(readdirSync(orphan),['sentinel']);
}));
test('R05 junction session is rejected even when its target contains a valid receipt',async()=>fixture(async f=>{
 const q={projectId:f.A.projectId};const a=await f.post('create',q);assert.equal(a.status,200);
 const sessions=join(f.a,'.weavespace','ai','sessions'),target=join(sessions,a.body.ref.sessionId);
 symlinkSync(target,join(sessions,randomUUID()),'junction');
 assert.equal((await f.post('list',q)).status,403);
}));
test('R06 no startup configuration loads no native addon; invalid config rejected',()=>{
 let loads=0;const load=()=>{loads++;throw Error('must not load');};
 assert.equal(readAiStartup(undefined,'win32',load),undefined);
 assert.throws(()=>readAiStartup(JSON.stringify({version:1,projects:[],catalog:[],apiKey:'synthetic'}),'win32',load));
 assert.throws(()=>readAiStartup('{}','linux',load));assert.equal(loads,0);
});
