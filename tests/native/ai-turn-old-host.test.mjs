import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {test} from 'node:test';
import {createRequire} from 'node:module';
import {mkdtempSync,realpathSync,rmSync,mkdirSync,writeFileSync,readFileSync,readdirSync,existsSync,symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {randomUUID,createHash} from 'node:crypto';
import {createAiClient} from '../../apps/shell/src/client/ai-client.ts';
const oldRoot=process.env.WS_AIUX02_OLD_ROOT;
assert.ok(oldRoot,'explicit fixed old checkout required');
const {createShellServer}=await import(pathToFileURL(join(oldRoot,'apps/server/src/server.ts')).href);
import {createProjectRuntime} from '../../apps/server/src/project-runtime.ts';
import {inspectProjectRoot} from '../../packages/project-registry/index.ts';
const {createAiHostExtension}=await import(pathToFileURL(join(oldRoot,'apps/server/src/ai-host-extension.ts')).href);
import {readAiStartup} from '../../apps/server/src/ai-startup.ts';
import {createApprovedCatalogStore} from '../../apps/server/src/ai-approved-catalog.ts';
import {createFileProjectStore} from '../../apps/server/src/store/index.ts';
const native=createRequire(import.meta.url)(resolve('packages/storage/native/windows/build/Release/ai_session_native.node'));
const vault=createRequire(import.meta.url)(resolve('packages/ai/native/windows/build/Release/ai_credential_vault.node'));
const temp=realpathSync.native(tmpdir());
const api='/api/extensions/ai/';
function entry(projectId,rootDir){
 const r=inspectProjectRoot(rootDir);assert.equal(r.status,'READY');
 return {projectId,name:projectId,rootDir,canonicalRoot:r.canonicalRoot,rootToken:r.rootToken,grantedAt:new Date().toISOString(),grantSource:'os-dialog'};
}
async function fixture(fn,modelDeps,hostFetcher,catalogActivation){
 const base=mkdtempSync(join(temp,'ws-ai-host-registration-'));let server,runtime;
 try{
  const a=join(base,'a'),b=join(base,'b');mkdirSync(a);mkdirSync(b);
  writeFileSync(join(a,'doc.md'),'original');
  const A=entry('project-a',a),B=entry('project-b',b);
  const store={durability:'memory',load:()=>[A,B],async commitAdd(){throw Error('unexpected');},async commitRename(){throw Error('unexpected');},async commitRevoke(){}};
  const config={version:1,projects:[{projectId:A.projectId,rootToken:A.rootToken}],catalog:[]};
  let token;
  const managed={create:deps=>(runtime=createProjectRuntime({...deps,store,grantSource:'os-dialog',allowEphemeralRevocation:true}))};
  async function start(raw=JSON.stringify(config)){
   const createLocalExtension=modelDeps?(deps=>createAiHostExtension({...deps,config:{native,projects:config.projects,models:modelDeps,catalogActivation}})):readAiStartup(raw);
   const previousFetch=globalThis.fetch;
   if(hostFetcher)globalThis.fetch=hostFetcher;
   try{server=await createShellServer({port:0,managed,createLocalExtension});}
   finally{if(hostFetcher)globalThis.fetch=previousFetch;}
   token=(await (await fetch(server.url+'/api/session-token')).json()).token;assert.ok(token);
  }
  async function restartWithoutAi(){
   await server.close();
   server=await createShellServer({port:0,managed});
   token=(await (await fetch(server.url+'/api/session-token')).json()).token;assert.ok(token);
  }
  async function availability(){
   const response=await fetch(server.url+'/api/extensions/ai/availability');
   return {status:response.status,body:await response.json()};
  }
  async function request(action,body,options={}){
   return fetch(server.url+api+action,{method:'POST',headers:{'content-type':'application/json',...(options.token===false?{}:{'x-ws-token':options.token??token}),...(options.origin===false?{}:{origin:options.origin??server.url})},body:JSON.stringify(body),signal:options.signal});
  }
  async function post(action,body,options={}){
   const res=await request(action,body,options);
   return {status:res.status,body:await res.json()};
  }
  await start();
  await fn({a,b,A,B,config,post,request,availability,restartWithoutAi,get url(){return server.url;},async newToken(){return (await (await fetch(server.url+'/api/session-token')).json()).token;},get runtime(){return runtime;},async restart(raw){await server.close();await start(raw);}});
 }finally{if(server)await server.close();rmSync(base,{recursive:true,force:true});}
}

const profile={id:'test',label:'Old model',model:'synthetic',endpoint:'https://provider.example/v1/chat/completions'};
const frames='data: {"choices":[{"index":0,"delta":{"content":"old host reply"},"finish_reason":null}]}\n\ndata: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';
const modelDeps={catalog:[profile],vault:{read:()=> 'synthetic-only-key',write:()=>true,remove:()=>true},canUse:()=>true,canManage:()=>true,fetcher:async()=>new Response(frames,{headers:{'content-type':'text/event-stream'}})};
test('AIUX02-RB01 actual old Host checkout negotiates explicit 404, new client sends once and reads legacy',async()=>fixture(async f=>{
 const q={projectId:f.A.projectId},created=await f.post('create',q);assert.equal(created.status,200);
 const ref=created.body.ref;
 assert.equal((await f.post('turn-capabilities',q)).status,404);
 const original=globalThis.fetch,calls=[];
 globalThis.fetch=async(url,init)=>{
  if(typeof url!=='string'||!url.startsWith('/'))return original(url,init);
  calls.push({url,body:init?.body});
  const headers=new Headers(init?.headers);if(init?.method==='POST')headers.set('origin',f.url);
  return original(f.url+url,{...init,headers});
 };
 try{
  const port=createAiClient(()=>true,()=> 'Never sent to old Host');
  const events=[];const r=await port.turns.send(ref,'test','old host request',e=>events.push(e),new AbortController().signal);
  assert.equal(r.status,'completed');
  const sent=calls.filter(x=>x.url.endsWith('/send'));assert.equal(sent.length,1);
  assert.deepEqual(JSON.parse(sent[0].body),{...ref,profileId:'test',content:'old host request'});
  const history=await port.turns.read(ref);assert.deepEqual(history.turns.map(t=>t.status),['legacy','legacy']);
  assert.equal(history.turns[1].assistant.content,'old host reply');
  assert.equal(calls.filter(x=>x.url.endsWith('/read-turns')).length,0);
 }finally{globalThis.fetch=original;}
},modelDeps));
