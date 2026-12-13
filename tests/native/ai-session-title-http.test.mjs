import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createRequire} from 'node:module';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,realpathSync,mkdirSync,rmSync,writeFileSync,readFileSync,linkSync,readdirSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {createShellServer} from '../../apps/server/src/server.ts';
import {createAiHostExtension} from '../../apps/server/src/ai-host-extension.ts';
import {createApprovedCatalogStore} from '../../apps/server/src/ai-approved-catalog.ts';
import {createApprovedProviderStore} from '../../apps/server/src/ai-approved-provider-store.ts';
import {createAdapterPluginHost,createAdapterPluginPreference} from '../../apps/server/src/ai-adapter-plugins.ts';
import {createProviderManagement} from '../../apps/server/src/ai-provider-management.ts';
import {serializeConfig} from '../../apps/server/src/store/config.ts';
import {inspectProjectRoot} from '../../packages/project-registry/root-status.ts';
const native=createRequire(import.meta.url)(resolve('packages/storage/native/windows/build/Release/ai_session_native.node'));
test('AIUX05-H01 real Windows owned title HTTP, CAS, same names, restart and denied scope',async()=>{
 assert.equal(process.platform,'win32');
 const base=mkdtempSync(join(realpathSync.native(tmpdir()),'ws-cfg06-host-')),store=join(base,'store'),dir=join(base,'project');
 mkdirSync(store);mkdirSync(dir);writeFileSync(join(dir,'doc.md'),'original');
 const info=inspectProjectRoot(dir);assert.equal(info.status,'READY');
 const project={projectId:'project-a',name:'Fixture',rootDir:dir,canonicalRoot:info.canonicalRoot,rootToken:info.rootToken,grantedAt:new Date().toISOString(),grantSource:'os-dialog'};
 writeFileSync(join(store,'workspace.json'),serializeConfig({version:5,commitSeq:0,issuedIds:[project.projectId],revoked:[],projects:[project],hidden:[],trash:[],metadata:[]}));
 const values=new Map(),vault={read:k=>values.get(k)??null,write:(k,v)=>{values.set(k,v);return true;},remove:k=>values.delete(k)};
 let server,approved=false,grants=[{projectId:'project-a',rootToken:info.rootToken}],calls=[],probeApproval=true;
 async function start(){
  server=await createShellServer({port:0,managedStore:{dir:store},createLocalExtension:deps=>{
   const models={catalog:[],vault,canUse:a=>a===deps.actorId,canManage:a=>a===deps.actorId,fetcher:async(url,init)=>{
    calls.push({url:String(url),auth:new Headers(init.headers).get('authorization')});
    return init.method==='GET'?Response.json({data:[{id:'wire-a'}]}):new Response('data: {"choices":[{"index":0,"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}});
   }};
   const providerManagement=createProviderManagement({store:createApprovedProviderStore(store,vault),legacy:createApprovedCatalogStore(store,vault),models,adapterPlugins:createAdapterPluginHost(createAdapterPluginPreference(store,vault)),
    storeScope:realpathSync.native(store).toLowerCase(),actorId:deps.actorId,authorize:()=>!deps.isDisposed(),approveSave:async()=>approved,approveProbe:async()=>approved?probeApproval:false});
   return createAiHostExtension({...deps,config:{native,projects:grants,models,providerManagement}});
  }});
 }
 async function post(action,body,options={}){
  const token=(await(await fetch(server.url+'/api/session-token')).json()).token;
  const r=await fetch(server.url+'/api/extensions/ai/'+action,{method:'POST',headers:{'content-type':'application/json',...(options.noToken?{}:{'x-ws-token':token}),origin:options.origin??server.url},body:JSON.stringify(body)});
  if(r.headers.get('content-type')?.includes('application/x-ndjson'))return {status:r.status,body:(await r.text()).trim().split('\n').map(JSON.parse)};
  return {status:r.status,body:await r.json()};
 }

 const catalog={version:2,providers:[{id:'p',name:'Provider',protocol:'openai-chat-completions',baseUrl:'https://apihub.agnes-ai.cn/v1',enabled:true,models:[{id:'m',modelId:'agnes-3.0-flash',displayName:'Historical label',enabled:true}]}]};

 const q={projectId:'project-a'};
 const restart=async()=>{await server.close();server=undefined;await start();};
 const titles=(ref,ids=[ref.sessionId])=>post('session-titles',{projectId:ref.projectId,projectDataId:ref.projectDataId,sessionIds:ids});
 const rename=(ref,revision,head,title,mutationId=randomUUID())=>post('rename-session',{...ref,rename:{expectedRevision:revision,expectedHead:head,title,mutationId}});
 try{
  await start();approved=true;
  assert.equal((await post('provider-settings-save',{catalog,edits:[{providerId:'p',operation:'set',secret:'fixture-key'}],expectedRevision:null})).status,200);
  const a=await post('create',q),b=await post('create',q);assert.equal(a.status,200);assert.equal(b.status,200);
  const ref=a.body.ref,other=b.body.ref;
  const result=await post('send',{...ref,profileId:'m',content:'first',turnProtocol:1,displayName:'name'});
  assert.equal(result.body.at(-1).result.status,'completed');
  const before=await post('read-turns',ref);
  assert.deepEqual((await titles(ref,[ref.sessionId,other.sessionId])).body.titles.map(t=>[t.status,t.revision,t.title]),[['ready',0,null],['ready',0,null]]);
  const one=await rename(ref,0,null,'同名😀');assert.equal(one.status,200);assert.equal(one.body.status,'committed');
  const two=await rename(other,0,null,'同名😀');assert.equal(two.status,200);
  assert.equal((await rename(ref,0,null,'stale')).body.status,'conflict');
  const mid=randomUUID(),next=await rename(ref,1,one.body.head,'第二个标题',mid);assert.equal(next.status,200);
  assert.equal((await rename(ref,1,one.body.head,'第二个标题',mid)).body.status,'duplicate');
  const both=await titles(ref,[ref.sessionId,other.sessionId]);assert.deepEqual(both.body.titles.map(t=>t.title),['第二个标题','同名😀']);
  assert.deepEqual(await post('read-turns',ref),before);
  assert.equal((await titles(ref,[randomUUID()])).status,403);
  assert.equal((await titles({...ref,projectDataId:randomUUID()})).status,403);
  assert.equal((await titles(ref,[ref.sessionId,ref.sessionId])).status,400);
  assert.equal((await post('session-titles',{projectId:'foreign',projectDataId:ref.projectDataId,sessionIds:[ref.sessionId]})).status,403);
  assert.equal((await post('session-titles',{projectId:ref.projectId,projectDataId:ref.projectDataId,sessionIds:[ref.sessionId]},{noToken:true})).status,403);
  assert.equal((await rename(ref,2,next.body.head,'bad\nline')).status,400);
  await restart();assert.deepEqual(await titles(ref,[ref.sessionId,other.sessionId]),both);assert.deepEqual(await post('read-turns',ref),before);
  // Native hardlink must not expose or overwrite the title. Original user file remains untouched.
  const dir2=join(dir,'.weavespace','ai','sessions',other.sessionId);
  const source=join(dir,'doc.md'),unsafe=join(dir2,'title-000002.json');
  linkSync(source,unsafe);
  const blocked=await titles(ref,[ref.sessionId,other.sessionId]);
  assert.equal(blocked.body.titles[0].title,'第二个标题');assert.deepEqual(blocked.body.titles[1],{sessionId:other.sessionId,status:'unconfirmed'});
  assert.notEqual((await rename(other,1,two.body.head,'must not write')).status,200);
  assert.equal(readFileSync(source,'utf8'),'original');assert.equal(readFileSync(unsafe,'utf8'),'original');
  assert.equal(readdirSync(dir2).filter(x=>x.startsWith('title-')).length,2);
  assert.deepEqual(await post('read-turns',ref),before);assert.equal(calls.length,1);
  grants=[];await restart();assert.equal((await titles(ref)).status,403);assert.equal((await rename(ref,2,next.body.head,'denied')).status,403);
 }finally{if(server)await server.close();rmSync(base,{recursive:true,force:true});}
});
