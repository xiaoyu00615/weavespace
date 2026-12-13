import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {test} from 'node:test';
import {createRequire} from 'node:module';
import {mkdtempSync,realpathSync,rmSync,mkdirSync,writeFileSync,readFileSync,readdirSync,existsSync,symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {randomUUID,createHash} from 'node:crypto';
import {createDiagnosticRecorder} from '../../packages/observability/index.ts';
import {createShellServer} from '../../apps/server/src/server.ts';
import {createProjectRuntime} from '../../apps/server/src/project-runtime.ts';
import {inspectProjectRoot} from '../../packages/project-registry/index.ts';
import {createAiHostExtension} from '../../apps/server/src/ai-host-extension.ts';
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
 const base=mkdtempSync(join(temp,'ws-ai-host-registration-'));let server,runtime;const diagnostics=createDiagnosticRecorder([]);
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
   try{server=await createShellServer({port:0,managed,createLocalExtension,diagnosticLogger:diagnostics.logger});}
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
  await fn({a,b,A,B,config,post,request,availability,diagnostics,restartWithoutAi,async newToken(){return (await (await fetch(server.url+'/api/session-token')).json()).token;},get runtime(){return runtime;},async restart(raw){await server.close();await start(raw);}});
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

const profile={id:'test',label:'Test',model:'synthetic',endpoint:'https://provider.example/v1/chat/completions'};
function modelConfig(fetcher){
 return {catalog:[profile],vault:{read:()=> 'synthetic-only-key',write:()=>true,remove:()=>true},canUse:()=>true,canManage:()=>true,fetcher};
}
const frames='data: {"choices":[{"index":0,"delta":{"content":"hello"},"finish_reason":null}]}\n\ndata: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';
const reply=()=>new Response(frames,{headers:{'content-type':'text/event-stream'}});
function streamReader(response){
 const reader=response.body.getReader(),decoder=new TextDecoder();let buffer='',ended=false;
 return {async next(){
  while(!buffer.includes('\n')&&!ended){
   const r=await reader.read();ended=r.done;buffer+=r.done?decoder.decode():decoder.decode(r.value,{stream:true});
  }
  if(!buffer.includes('\n'))return null;
  const i=buffer.indexOf('\n'),line=buffer.slice(0,i);buffer=buffer.slice(i+1);return JSON.parse(line);
 },async all(){const out=[];for(let v;(v=await this.next())!==null;)out.push(v);return out;}};
}
test('T01 real HTTP streams model deltas and final confirmed persisted turn',async()=>fixture(async f=>{
 const q={projectId:f.A.projectId};const created=await f.post('create',q);assert.equal(created.status,200);
 assert.deepEqual((await f.post('models',q)).body.profiles,[{id:'test',label:'Test',model:'synthetic'}]);
 const res=await f.request('send',{...created.body.ref,profileId:'test',content:'question'});
 assert.equal(res.status,200);assert.match(res.headers.get('content-type'),/application\/x-ndjson/);
 const events=await streamReader(res).all();
 assert.equal(events[0].type,'accepted');
 assert.ok(events.some(x=>x.event?.event?.type==='delta'&&x.event.event.text==='hello'));
 assert.equal(events.at(-1).result.status,'completed');
 assert.ok(!JSON.stringify(events).includes('synthetic-only-key'));
 const diag=f.diagnostics.snapshot().filter(x=>x.event==='AI_REQUEST_RESULT');
 assert.deepEqual(diag.map(x=>[x.action,x.result]),[['send-text','COMPLETED']]);
 assert.ok(diag[0].operationId&&diag[0].durationMs>=0);
 for(const secret of ['synthetic-only-key','question','hello',created.body.ref.sessionId,created.body.ref.projectDataId,f.a,f.A.projectId])assert.equal(JSON.stringify(diag).includes(secret),false);
 console.log('DIAG02B-AI01 actual HTTP completed and redacted PASS');
 await f.restart();
 assert.deepEqual((await f.post('read',created.body.ref)).body.messages,[{role:'user',content:'question'},{role:'assistant',content:'hello'}]);
},modelConfig(async()=>reply())));
test('T02 invalid profile and foreign session do not invoke transport or append',async()=>{
 let calls=0;
 await fixture(async f=>{
  const created=await f.post('create',{projectId:f.A.projectId}),ref=created.body.ref;
  assert.equal((await f.post('send',{...ref,profileId:'unknown',content:'q'})).status,403);
  assert.equal((await f.post('send',{...ref,sessionId:randomUUID(),profileId:'test',content:'q'})).status,403);
  assert.equal((await f.post('send',{...ref,profileId:'test',content:'q',tools:[]})).status,400);
  assert.deepEqual((await f.post('read',ref)).body.messages,[]);assert.equal(calls,0);
 },modelConfig(async()=>{calls++;return reply();}));
});
test('T03 cancel is bound to originating token and conversation, preserves user only',{timeout:10000},async()=>{
 let aborted=false;
 await fixture(async f=>{
  const created=await f.post('create',{projectId:f.A.projectId}),ref=created.body.ref;
  const res=await f.request('send',{...ref,profileId:'test',content:'cancel me'}),reader=streamReader(res);
  const first=await reader.next();assert.equal(first.type,'accepted');
  for(let frame;(frame=await reader.next())!==null;)if(frame.event?.event?.type==='delta')break;
  const body={...ref,requestId:first.requestId};
  assert.equal((await f.post('cancel',body,{token:await f.newToken()})).status,403);
  assert.equal((await f.post('cancel',{...body,sessionId:randomUUID()})).status,403);
  assert.equal((await f.post('cancel',body)).status,200);
  const rest=await reader.all();assert.equal(rest.at(-1).result.status,'cancelled');
  assert.equal(aborted,true);
  assert.deepEqual((await f.post('read',ref)).body.messages,[{role:'user',content:'cancel me'}]);
  const diag=f.diagnostics.snapshot().filter(x=>x.event==='AI_REQUEST_RESULT');
  assert.deepEqual(diag.filter(x=>x.action==='cancel-request').map(x=>x.result),['UNAVAILABLE','UNAVAILABLE','CANCELLED']);
  assert.deepEqual(diag.filter(x=>x.action==='send-text').map(x=>x.result),['CANCELLED']);
  for(const secret of ['cancel me','partial',first.requestId,ref.sessionId,ref.projectDataId])assert.equal(JSON.stringify(diag).includes(secret),false);
  console.log('DIAG02B-AI02 actual HTTP cancellation and denied ownership PASS');
 },modelConfig(async(_url,init)=>new Response(new ReadableStream({start(c){
  c.enqueue(Buffer.from('data: {"choices":[{"index":0,"delta":{"content":"partial"},"finish_reason":null}]}\n\n'));
  init.signal.addEventListener('abort',()=>{aborted=true;try{c.close();}catch{}},{once:true});
 }}),{headers:{'content-type':'text/event-stream'}})));
});
test('T04 failed provider returns failed turn; no assistant message persisted',async()=>fixture(async f=>{
 const created=await f.post('create',{projectId:f.A.projectId}),ref=created.body.ref;
 const res=await f.request('send',{...ref,profileId:'test',content:'question'});
 const events=await streamReader(res).all();assert.equal(events.at(-1).result.status,'failed');
 assert.deepEqual((await f.post('read',ref)).body.messages,[{role:'user',content:'question'}]);
 const diag=f.diagnostics.snapshot().filter(x=>x.event==='AI_REQUEST_RESULT');
 assert.deepEqual(diag.map(x=>[x.action,x.result]),[['send-text','FAILED']]);
 for(const secret of ['private-provider-error','synthetic-only-key','question',ref.sessionId])assert.equal(JSON.stringify(diag).includes(secret),false);
 console.log('DIAG02B-AI03 actual provider failure and redaction PASS');
},modelConfig(async()=>new Response('private-provider-error',{status:401}))));

test('T05 credential settings are write-only, restricted to known profile and project',async()=>{
 const values=new Map();let calls=0;
 const deps={...modelConfig(async(_u,init)=>{assert.equal(init.headers.Authorization,'Bearer synthetic-set-key');calls++;return reply();}),
  vault:{read:k=>values.get(k)??null,write:(k,v)=>{values.set(k,v);return true;},remove:k=>{values.delete(k);return true;}}};
 await fixture(async f=>{
  const q={projectId:f.A.projectId,profileId:'test'};
  assert.deepEqual(await f.post('credential-status',q),{status:200,body:{status:'ready',configured:false}});
  assert.equal((await f.post('credential-set',{...q,secret:'synthetic-set-key'},{token:false})).status,403);
  assert.equal((await f.post('credential-set',{...q,secret:'synthetic-set-key',endpoint:'https://foreign.example'})).status,400);
  assert.equal((await f.post('credential-set',{...q,projectId:f.B.projectId,secret:'synthetic-set-key'})).status,403);
  assert.equal(values.size,0);
  const saved=await f.post('credential-set',{...q,secret:'synthetic-set-key'});
  assert.deepEqual(saved,{status:200,body:{status:'ready'}});
  assert.deepEqual(await f.post('credential-status',q),{status:200,body:{status:'ready',configured:true}});
  assert.deepEqual(await f.post('connection-test',q),{status:200,body:{status:'ready'}});
  assert.equal(calls,1);
  assert.deepEqual(await f.post('credential-clear',q),{status:200,body:{status:'ready'}});
  assert.deepEqual(await f.post('credential-status',q),{status:200,body:{status:'ready',configured:false}});
 },deps);
});

test('T06 agent readiness is project-bound, read-only and cannot enable execution',async()=>fixture(async f=>{
 const q={projectId:f.A.projectId};
 const expected={version:1,engine:'dsh',state:'blocked',reason:'isolation-unverified',executionEnabled:false};
 assert.deepEqual(await f.post('agent-status',q),{status:200,body:expected});
 assert.equal((await f.post('agent-status',q,{token:false})).status,403);
 assert.equal((await f.post('agent-status',{projectId:f.B.projectId})).status,403);
 assert.equal((await f.post('agent-status',{...q,executionEnabled:true})).status,400);
 assert.equal((await f.post('agent-run',{...q,content:'synthetic'})).status,404);
 assert.equal(existsSync(join(f.a,'.weavespace')),false);
}));


test('R07 valid managed startup config loads native backends and composes the Host extension',()=>{
 const loaded=[];
 const native={listNames(){return [];},openDirectory(){return {}; }};
 const vault={read(){return null;},write(){return true;},remove(){return true;}};
 const raw=JSON.stringify({
  version:1,
  projects:[{projectId:'project-a',rootToken:'1:2:3'}],
  catalog:[{id:'chat',label:'Chat',model:'test-model',endpoint:'https://provider.example/v1/chat/completions'}],
 });
 const create=readAiStartup(raw,'win32',path=>{
  loaded.push(path);
  return path.includes('ai_session_native.node')?native:vault;
 });
 assert.equal(typeof create,'function');
 assert.equal(loaded.length,2);
 const extension=create({
  actorId:'host',
  runtime:{assertUsable(){throw Error('not invoked');},withDiskOp:async(_id,work)=>work()},
  permission:{authorize(){return {allowed:false};}},
  isDisposed:()=>false,
 });
 assert.equal(typeof extension.handlePost,'function');
});

test('R08 AI availability endpoint reflects actual extension composition and fails closed',async()=>fixture(async f=>{
 assert.deepEqual(await f.availability(),{status:200,body:{status:'APPLIED',available:true}});
 await f.restartWithoutAi();
 assert.deepEqual(await f.availability(),{status:200,body:{status:'APPLIED',available:false}});
}));

test('R09 managed Host uses the real Windows credential vault with a synthetic provider',async()=>{
 const profile={id:randomUUID(),label:'Native vault test',model:'synthetic-model',endpoint:'https://provider.example/v1/chat/completions'};
 const secret='synthetic-native-vault-'+randomUUID();
 const target=createHash('sha256').update(JSON.stringify(['weavespace-ai-v1',profile.id,profile.endpoint])).digest('hex');
 const providerCalls=[];
 const providerFetch=async(url,init)=>{
  providerCalls.push({url:String(url),authorization:new Headers(init.headers).get('Authorization'),body:JSON.parse(init.body)});
  return new Response(frames,{headers:{'content-type':'text/event-stream'}});
 };
 try{
  await fixture(async f=>{
   const raw=JSON.stringify({version:1,projects:[{projectId:f.A.projectId,rootToken:f.A.rootToken}],catalog:[profile]});
   await f.restart(raw);
   const settings={projectId:f.A.projectId,profileId:profile.id};
   assert.deepEqual(await f.post('credential-set',{...settings,secret}),{status:200,body:{status:'ready'}});
   assert.deepEqual(await f.post('credential-status',settings),{status:200,body:{status:'ready',configured:true}});
   assert.deepEqual(await f.post('connection-test',settings),{status:200,body:{status:'ready'}});
   assert.equal(providerCalls.length,1);
   assert.equal(providerCalls[0].authorization,'Bearer '+secret);
   const created=await f.post('create',{projectId:f.A.projectId});assert.equal(created.status,200);
   const response=await f.request('send',{...created.body.ref,profileId:profile.id,content:'native vault roundtrip'});
   assert.equal(response.status,200);
   const events=await streamReader(response).all();
   assert.equal(events.at(-1).result.status,'completed');
   assert.equal(providerCalls.length,2);
   assert.equal(providerCalls[1].authorization,'Bearer '+secret);
   const read=await f.post('read',created.body.ref);
   assert.deepEqual(read.body.messages,[{role:'user',content:'native vault roundtrip'},{role:'assistant',content:'hello'}]);
   assert.equal(JSON.stringify({settings,events,read}).includes(secret),false);
  },undefined,providerFetch);
 }finally{
  assert.equal(vault.remove(target),true);
  assert.equal(vault.read(target),null);
 }
});

test('R10 main.ts managed process loads the configured AI Host and project allowlist',{timeout:20000},async()=>{
 const base=mkdtempSync(join(temp,'ws-ai-main-process-'));
 const projectRoot=join(base,'project'),storeDir=join(base,'store');
 mkdirSync(projectRoot);
 const projectId='proc-'+randomUUID().replaceAll('-','').slice(0,16);
 const record=entry(projectId,projectRoot);
 const seed=createFileProjectStore({dir:storeDir});
 try{await seed.commitAdd({...record,opId:'op-'+randomUUID()});}
 finally{seed.close();}
 const profile={id:'proc-'+randomUUID().slice(0,12),label:'Process startup test',model:'synthetic-model',endpoint:'https://provider.example/v1/chat/completions'};
 const raw=JSON.stringify({version:1,projects:[{projectId,rootToken:record.rootToken}],catalog:[profile]});
 const child=spawn(process.execPath,['--experimental-strip-types','apps/server/src/main.ts','--workspace-store',storeDir,'0'],{
  cwd:process.cwd(),env:{...process.env,WS_AI_HOST_CONFIG:raw},stdio:['ignore','pipe','pipe'],windowsHide:true,
 });
 let stdout='',stderr='',spawnError;
 child.stdout.setEncoding('utf8');child.stdout.on('data',chunk=>{stdout+=chunk;});
 child.stderr.setEncoding('utf8');child.stderr.on('data',chunk=>{stderr+=chunk;});
 child.on('error',error=>{spawnError=error;});
 const exited=new Promise(resolve=>child.once('close',(code,signal)=>resolve({code,signal})));
 try{
  const deadline=Date.now()+12000;let url;
  while(Date.now()<deadline){
   if(spawnError)throw spawnError;
   const match=stdout.match(/\[g1\]\s+live api\s+(http:\/\/(?:127\.0\.0\.1|\[::1\]):\d+)/);
   if(match){url=match[1];break;}
   if(child.exitCode!==null||child.signalCode!==null)throw Error('main.ts exited before listening; stdout='+stdout+' stderr='+stderr);
   await new Promise(resolve=>setTimeout(resolve,25));
  }
  assert.ok(url,'main.ts did not announce a listening URL; stdout='+stdout+' stderr='+stderr);
  const tokenResponse=await fetch(url+'/api/session-token',{signal:AbortSignal.timeout(3000)});
  assert.equal(tokenResponse.status,200);
  const tokenBody=await tokenResponse.json();assert.equal(typeof tokenBody.token,'string');
  const availabilityResponse=await fetch(url+'/api/extensions/ai/availability',{signal:AbortSignal.timeout(3000)});
  assert.deepEqual(await availabilityResponse.json(),{status:'APPLIED',available:true});
  const headers={'content-type':'application/json','x-ws-token':tokenBody.token,origin:url};
  const modelsResponse=await fetch(url+'/api/extensions/ai/models',{method:'POST',headers,body:JSON.stringify({projectId}),signal:AbortSignal.timeout(3000)});
  assert.equal(modelsResponse.status,200);
  const models=await modelsResponse.json();
  assert.deepEqual(models,{status:'ready',profiles:[{id:profile.id,label:profile.label,model:profile.model}]});
  const listResponse=await fetch(url+'/api/extensions/ai/list',{method:'POST',headers,body:JSON.stringify({projectId}),signal:AbortSignal.timeout(3000)});
  assert.equal(listResponse.status,200);
  assert.deepEqual(await listResponse.json(),{status:'ready',projectDataId:null,sessionIds:[]});
  assert.equal(existsSync(join(projectRoot,'.weavespace')),false);
 }finally{
  if(child.exitCode===null&&child.signalCode===null)child.kill('SIGTERM');
  let result=await Promise.race([exited,new Promise(resolve=>setTimeout(()=>resolve(null),4000))]);
  if(!result&&child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');
  if(!result)await Promise.race([exited,new Promise(resolve=>setTimeout(()=>resolve(null),3000))]);
  rmSync(base,{recursive:true,force:true});
 }
});

test('R11 main.ts process performs native-vault chat through a synthetic provider',{timeout:30000},async()=>{
 const base=mkdtempSync(join(temp,'ws-ai-main-provider-'));
 const projectRoot=join(base,'project'),storeDir=join(base,'store');
 mkdirSync(projectRoot);
 const projectId='proc-'+randomUUID().replaceAll('-','').slice(0,16);
 const record=entry(projectId,projectRoot);
 const seed=createFileProjectStore({dir:storeDir});
 try{await seed.commitAdd({...record,opId:'op-'+randomUUID()});}
 finally{seed.close();}
 const profile={id:'proc-'+randomUUID().slice(0,12),label:'Main process test',model:'synthetic-model',endpoint:'https://provider.example/v1/chat/completions'};
 const secret='synthetic-main-vault-'+randomUUID();
 const target=createHash('sha256').update(JSON.stringify(['weavespace-ai-v1',profile.id,profile.endpoint])).digest('hex');
 const callFile=join(base,'provider-calls.jsonl'),shimFile=join(base,'provider-shim.mjs');
 const shimSource=[
  "import {appendFileSync} from 'node:fs';",
  `const endpoint=${JSON.stringify(profile.endpoint)};`,
  `const callFile=${JSON.stringify(callFile)};`,
  `const frames=${JSON.stringify(frames)};`,
  "const originalFetch=globalThis.fetch;",
  "globalThis.fetch=async(input,init={})=>{",
  " const url=typeof input==='string'?input:input instanceof URL?input.href:input.url;",
  " if(url!==endpoint)return originalFetch(input,init);",
  " appendFileSync(callFile,JSON.stringify({authorization:new Headers(init.headers).get('Authorization'),body:JSON.parse(init.body)})+'\\n');",
  " return new Response(frames,{headers:{'content-type':'text/event-stream'}});",
  "};",
 ].join('\n');
 writeFileSync(shimFile,shimSource,'utf8');
 const raw=JSON.stringify({version:1,projects:[{projectId,rootToken:record.rootToken}],catalog:[profile]});
 assert.equal(vault.write(target,secret),true);
 const child=spawn(process.execPath,['--experimental-strip-types','--import',pathToFileURL(shimFile).href,
  'apps/server/src/main.ts','--workspace-store',storeDir,'0'],{
  cwd:process.cwd(),env:{...process.env,WS_AI_HOST_CONFIG:raw},stdio:['ignore','pipe','pipe'],windowsHide:true,
 });
 let stdout='',stderr='',spawnError;
 child.stdout.setEncoding('utf8');child.stdout.on('data',chunk=>{stdout+=chunk;});
 child.stderr.setEncoding('utf8');child.stderr.on('data',chunk=>{stderr+=chunk;});
 child.on('error',error=>{spawnError=error;});
 const exited=new Promise(resolve=>child.once('close',(code,signal)=>resolve({code,signal})));
 try{
  const deadline=Date.now()+12000;let url;
  while(Date.now()<deadline){
   if(spawnError)throw spawnError;
   const match=stdout.match(/\[g1\]\s+live api\s+(http:\/\/(?:127\.0\.0\.1|\[::1\]):\d+)/);
   if(match){url=match[1];break;}
   if(child.exitCode!==null||child.signalCode!==null)throw Error('main.ts exited before listening; stdout='+stdout+' stderr='+stderr);
   await new Promise(resolve=>setTimeout(resolve,25));
  }
  assert.ok(url,'main.ts did not announce a listening URL; stdout='+stdout+' stderr='+stderr);
  const tokenResponse=await fetch(url+'/api/session-token',{signal:AbortSignal.timeout(5000)});
  assert.equal(tokenResponse.status,200);
  const tokenBody=await tokenResponse.json();
  const headers={'content-type':'application/json','x-ws-token':tokenBody.token,origin:url};
  const post=async(path,body)=>{
   const response=await fetch(url+'/api/extensions/ai/'+path,{method:'POST',headers,body:JSON.stringify(body),signal:AbortSignal.timeout(5000)});
   return {status:response.status,body:await response.json()};
  };
  assert.deepEqual(await (await fetch(url+'/api/extensions/ai/availability')).json(),{status:'APPLIED',available:true});
  const settings={projectId,profileId:profile.id};
  assert.deepEqual(await post('credential-status',settings),{status:200,body:{status:'ready',configured:true}});
  assert.deepEqual(await post('connection-test',settings),{status:200,body:{status:'ready'}});
  const created=await post('create',{projectId});assert.equal(created.status,200);
  const response=await fetch(url+'/api/extensions/ai/send',{method:'POST',headers,
   body:JSON.stringify({...created.body.ref,profileId:profile.id,content:'main process native vault chat'}),
   signal:AbortSignal.timeout(8000)});
  assert.equal(response.status,200);
  const events=await streamReader(response).all();
  assert.equal(events.at(-1).result.status,'completed');
  const read=await post('read',created.body.ref);
  assert.deepEqual(read.body.messages,[{role:'user',content:'main process native vault chat'},{role:'assistant',content:'hello'}]);
  const calls=readFileSync(callFile,'utf8').trim().split(/\r?\n/).map(line=>JSON.parse(line));
  assert.equal(calls.length,2);
  assert.ok(calls.every(call=>call.authorization==='Bearer '+secret));
  assert.equal(JSON.stringify({settings,events,read}).includes(secret),false);
  assert.deepEqual(await post('credential-clear',settings),{status:200,body:{status:'ready'}});
  assert.deepEqual(await post('credential-status',settings),{status:200,body:{status:'ready',configured:false}});
  assert.equal(vault.read(target),null);
 }finally{
  if(child.exitCode===null&&child.signalCode===null)child.kill('SIGTERM');
  let result=await Promise.race([exited,new Promise(resolve=>setTimeout(()=>resolve(null),4000))]);
  if(!result&&child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');
  if(!result)await Promise.race([exited,new Promise(resolve=>setTimeout(()=>resolve(null),3000))]);
  assert.equal(vault.remove(target),true);
  assert.equal(vault.read(target),null);
  rmSync(base,{recursive:true,force:true});
 }
});


test('R12 AI project enumeration uses current grant and never returns root identity',async()=>fixture(async f=>{
 for(const opts of [{token:false},{origin:false},{origin:'https://other.example'}])assert.equal((await f.post('projects',{},opts)).status,403);
 assert.equal((await f.post('projects',{projectId:f.B.projectId})).status,400);
 assert.deepEqual(await f.post('projects',{}),{status:200,body:{status:'ready',projectIds:[f.A.projectId]}});
 assert.equal(existsSync(join(f.a,'.weavespace')),false);
 assert.equal(existsSync(join(f.b,'.weavespace')),false);
 assert.equal((await f.post('list',{projectId:f.B.projectId})).status,403);
 await f.restart(JSON.stringify({...f.config,projects:[{projectId:f.A.projectId,rootToken:'1:2:3'}]}));
 assert.deepEqual(await f.post('projects',{}),{status:200,body:{status:'ready',projectIds:[]}});
 assert.equal((await f.post('list',{projectId:f.A.projectId})).status,403);
 await f.restartWithoutAi();
 assert.equal((await f.post('projects',{})).status,501);
}));

test('CAT04 model catalog route is read-only, project/token/origin-bound and never exposes credentials',async()=>{
 let calls=0,reads=0;
 const deps={...modelConfig(async()=>{calls++;return reply();}),vault:{read(){reads++;return 'synthetic-catalog-secret';},write(){throw Error('unexpected');},remove(){throw Error('unexpected');}}};
 await fixture(async f=>{
  const q={projectId:f.A.projectId};
  assert.deepEqual(await f.post('model-catalog',q),{status:200,body:{status:'ready',catalog:[profile]}});
  for(const options of [{token:false},{origin:false},{origin:'https://other.example'}])assert.equal((await f.post('model-catalog',q,options)).status,403);
  assert.equal((await f.post('model-catalog',{projectId:f.B.projectId})).status,403);
  assert.equal((await f.post('model-catalog',{...q,catalog:[{...profile,endpoint:'https://foreign.example/v1/chat/completions'}]})).status,400);
  assert.equal((await f.post('model-catalog-set',q)).status,404);
  assert.deepEqual((await f.post('models',q)).body.profiles,[{id:'test',label:'Test',model:'synthetic'}]);
  assert.equal(reads,0);assert.equal(calls,0);
  assert.equal(existsSync(join(f.a,'.weavespace')),false);
 },deps);
});

test('ACT05 catalog staging requires explicit native approval, remains inactive until restart, and cannot change project grants',async()=>{
 let approved=false,approvals=0,saves=0,stored;
 const activation={approve:async()=>{approvals++;return approved;},store:{load:()=>[profile],save(next){saves++;stored=next;}}};
 const deps=modelConfig(async()=>{throw Error('unexpected provider network');});
 await fixture(async f=>{
  const q={projectId:f.A.projectId,catalog:[{...profile,endpoint:'https://other.example/v1/chat/completions'}]};
  for(const opts of [{token:false},{origin:false},{origin:'https://other.example'}])assert.equal((await f.post('model-catalog-stage',q,opts)).status,403);
  assert.equal((await f.post('model-catalog-stage',{...q,projectId:f.B.projectId})).status,403);
  assert.equal((await f.post('model-catalog-stage',{...q,projects:[]})).status,400);
  assert.equal((await f.post('model-catalog-stage',{...q,catalog:[{...profile,apiKey:'synthetic'}]})).status,400);
  assert.equal(approvals,0);assert.equal(saves,0);
  assert.equal((await f.post('model-catalog-stage',q)).status,409);
  assert.equal(approvals,1);assert.equal(saves,0);
  approved=true;
  assert.deepEqual(await f.post('model-catalog-stage',q),{status:200,body:{status:'ready',restartRequired:true}});
  assert.equal(saves,1);assert.deepEqual(stored,q.catalog);
  assert.deepEqual((await f.post('model-catalog',{projectId:f.A.projectId})).body.catalog,[profile]);
  assert.equal((await f.post('model-catalog',{projectId:f.B.projectId})).status,403);
 },deps,undefined,activation);
});
test('ACT06 concurrent approval requests cannot commit another catalog while the first approval is pending',async()=>{
 let finish,entered,commits=0;
 const waiting=new Promise(r=>{entered=r;});
 const activation={approve:()=>new Promise(r=>{finish=r;entered();}),store:{load:()=>[profile],save(){commits++;}}};
 await fixture(async f=>{
  const q={projectId:f.A.projectId,catalog:[profile]};
  const first=f.post('model-catalog-stage',q);
  await waiting;
  try{
   assert.deepEqual(await f.post('model-catalog-stage',q),{status:409,body:{status:'busy'}});
   assert.equal(commits,0);
  }finally{finish(false);}
  assert.equal((await first).status,409);assert.equal(commits,0);
 },modelConfig(async()=>reply()),undefined,activation);
});

test('ACT07 real Windows vault receipt selects approved catalog on next startup composition',async()=>{
 const store=mkdtempSync(join(temp,'ws-ai-receipt-native-'));const owned=new Set();
 const wrapped={read:k=>vault.read(k),write:(k,v)=>{owned.add(k);return vault.write(k,v);},remove:k=>vault.remove(k)};
 const next={...profile,endpoint:'https://approved.example/v1/chat/completions'};
 try{
  const approved=createApprovedCatalogStore(store,wrapped);approved.save([next]);
  const raw=JSON.stringify({version:1,projects:[{projectId:'project-a',rootToken:'1:2:3'}],catalog:[profile]});
  const compose=readAiStartup(raw,'win32',p=>p.includes('ai_session_native.node')?native:wrapped,store);
  const extension=compose({actorId:'host',runtime:{assertUsable(){return {rootToken:'1:2:3',providerId:'p'};},withDiskOp:async(_id,work)=>work()},permission:{authorize(){return {allowed:true};}},isDisposed:()=>false});
  const request={clientKey:'test',isAuthorized:()=>true,signal:new AbortController().signal,stream(){throw Error('unexpected stream');}};
  assert.deepEqual(await extension.handlePost('/api/extensions/ai/model-catalog',{projectId:'project-a'},request),{httpStatus:200,body:{status:'ready',catalog:[next]}});
  assert.equal(owned.size,1);
 }finally{for(const key of owned)vault.remove(key);rmSync(store,{recursive:true,force:true});}
});

test('ACT08 authorization lost during native approval prevents persistence',async()=>{
 let allowed=true,saves=0;
 const activation={approve:async()=>{allowed=false;return true;},store:{load:()=>[profile],save(){saves++;}}};
 const extension=createAiHostExtension({actorId:'host',runtime:{assertUsable(){return {rootToken:'1:2:3',providerId:'p'};},withDiskOp:async(_id,work)=>work()},permission:{authorize(){return {allowed};}},isDisposed:()=>false,
  config:{native,projects:[{projectId:'project-a',rootToken:'1:2:3'}],models:modelConfig(async()=>{throw Error('unexpected network');}),catalogActivation:activation}});
 const request={clientKey:'test',isAuthorized:()=>true,signal:new AbortController().signal,stream(){throw Error('unexpected stream');}};
 assert.deepEqual(await extension.handlePost('/api/extensions/ai/model-catalog-stage',{projectId:'project-a',catalog:[profile]},request),{httpStatus:403,body:{status:'unavailable'}});
 assert.equal(saves,0);
});

test('AIUX02-W04 real HTTP capability, versioned send, legacy read and restart',async()=>fixture(async f=>{
 const q={projectId:f.A.projectId};
 assert.deepEqual(await f.post('turn-capabilities',q),{status:200,body:{status:'ready',turnProtocol:1,imageProtocol:1}});
 assert.equal((await f.post('turn-capabilities',{projectId:f.B.projectId})).status,403);
 const c=await f.post('create',q);assert.equal(c.status,200);const ref=c.body.ref;
 const body={...ref,profileId:'test',content:'你好😀',turnProtocol:1,displayName:'鱼玖'};
 for(const invalid of [{...body,turnProtocol:2},{...body,displayName:'x'.repeat(65)},{...body,modelLabel:'fake'},{...body,turnId:randomUUID()},{...body,at:new Date().toISOString()}])assert.equal((await f.post('send',invalid)).status,400);
 const events=await streamReader(await f.request('send',body)).all();
 assert.equal(events[0].turnProtocol,1);assert.equal(events.at(-1).result.status,'completed');
 const history=await f.post('read-turns',ref);assert.equal(history.status,200);
 const t=history.body.turns[0];assert.equal(t.turnId,events[0].requestId);assert.equal(t.status,'completed');assert.equal(t.user.displayName,'鱼玖');assert.equal(t.user.chars,3);assert.equal(t.assistant.model.profileId,'test');
 assert.equal(Object.hasOwn(t.user,'digest'),false);assert.equal(Object.hasOwn(t.user,'commit'),false);
 const old=await f.post('read',ref);assert.deepEqual(old.body.messages.map(m=>Object.keys(m)),[['role','content'],['role','content']]);
 await f.restart();assert.deepEqual(await f.post('read-turns',ref),history);
 const legacy=await streamReader(await f.request('send',{...ref,profileId:'test',content:'old client'})).all();
 assert.equal(legacy[0].turnProtocol,undefined);assert.equal(legacy.at(-1).result.status,'completed');
 const rows=await f.post('read-turns',ref);assert.deepEqual(rows.body.turns.map(t=>t.status),['completed','legacy','legacy']);
 assert.equal((await f.post('read-turns',{...ref,sessionId:randomUUID()})).status,403);
},modelConfig(reply)));
