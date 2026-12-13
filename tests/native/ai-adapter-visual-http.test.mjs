import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createRequire} from 'node:module';
import {mkdtempSync,realpathSync,mkdirSync,rmSync,writeFileSync,readFileSync} from 'node:fs';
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
test('AIUX02A-R01 real managed HTTP close/restart preserves adapter preference, history and scope',async()=>{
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
 const q={projectId:'project-a'},id='weavespace.ai-adapter-agnes';
 const visuals=async source=>{
  const r=await post('model-visuals',q);assert.equal(r.status,200);
  assert.equal(r.body.visuals.length,1);const v=r.body.visuals[0];
  assert.deepEqual([v.profileId,v.wireModel,v.source],['m','agnes-3.0-flash',source]);
  assert.ok(!JSON.stringify(r.body).includes('fixture-key')&&!JSON.stringify(r.body).includes('https://'));
  return v;
 };
 const restart=async()=>{await server.close();server=undefined;await start();};
 try{
  await start();approved=true;
  const saved=await post('provider-settings-save',{catalog,edits:[{providerId:'p',operation:'set',secret:'fixture-key'}],expectedRevision:null});assert.equal(saved.status,200);
  await visuals('plugin');
  const created=await post('create',q);assert.equal(created.status,200);
  const ref=created.body.ref,turn=await post('send',{...ref,profileId:'m',content:'first',turnProtocol:1,displayName:'name'});
  assert.equal(turn.body.at(-1).result.status,'completed');
  const history=await post('read-turns',ref);assert.equal(history.status,200);
  assert.equal(history.body.turns[0].assistant.model.label,'Historical label');
  assert.equal((await post('model-visuals',{projectId:'foreign'})).status,403);
  assert.equal((await post('model-visuals',q,{noToken:true})).status,403);
  assert.equal((await post('model-visuals',{...q,endpoint:'https://evil.test'})).status,400);
  assert.equal((await post('provider-settings-adapters-set',{id,enabled:false,expectedEnabled:true})).body.status,'ready');
  await visuals('default');assert.deepEqual(await post('read-turns',ref),history);
  await restart();await visuals('default');assert.deepEqual(await post('read-turns',ref),history);
  assert.equal((await post('provider-settings-adapters-set',{id,enabled:true,expectedEnabled:false})).body.status,'ready');
  await restart();await visuals('plugin');assert.deepEqual(await post('read-turns',ref),history);
  assert.equal(calls.length,1);assert.equal(readFileSync(join(dir,'doc.md'),'utf8'),'original');
 }finally{if(server)await server.close();rmSync(base,{recursive:true,force:true});}
});
