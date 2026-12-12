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
import {createProviderManagement} from '../../apps/server/src/ai-provider-management.ts';
import {serializeConfig} from '../../apps/server/src/store/config.ts';
import {inspectProjectRoot} from '../../packages/project-registry/root-status.ts';
const native=createRequire(import.meta.url)(resolve('packages/storage/native/windows/build/Release/ai_session_native.node'));
test('CFG06-H01 actual managed Host HTTP, project-independent settings, live model changes and denied legacy writes',async()=>{
 assert.equal(process.platform,'win32');
 const base=mkdtempSync(join(realpathSync.native(tmpdir()),'ws-cfg06-host-')),store=join(base,'store'),dir=join(base,'project');
 mkdirSync(store);mkdirSync(dir);writeFileSync(join(dir,'doc.md'),'original');
 const info=inspectProjectRoot(dir);assert.equal(info.status,'READY');
 const project={projectId:'project-a',name:'Fixture',rootDir:dir,canonicalRoot:info.canonicalRoot,rootToken:info.rootToken,grantedAt:new Date().toISOString(),grantSource:'os-dialog'};
 writeFileSync(join(store,'workspace.json'),serializeConfig({version:5,commitSeq:0,issuedIds:[project.projectId],revoked:[],projects:[project],hidden:[],trash:[],metadata:[]}));
 const values=new Map(),vault={read:k=>values.get(k)??null,write:(k,v)=>{values.set(k,v);return true;},remove:k=>values.delete(k)};
 let server,approved=false,grants=[],calls=[],probeApproval=true;
 async function start(){
  server=await createShellServer({port:0,managedStore:{dir:store},createLocalExtension:deps=>{
   const models={catalog:[],vault,canUse:a=>a===deps.actorId,canManage:a=>a===deps.actorId,fetcher:async(url,init)=>{
    calls.push({url:String(url),auth:new Headers(init.headers).get('authorization')});
    return init.method==='GET'?Response.json({data:[{id:'wire-a'}]}):new Response('data: {"choices":[{"index":0,"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}});
   }};
   const providerManagement=createProviderManagement({store:createApprovedProviderStore(store,vault),legacy:createApprovedCatalogStore(store,vault),models,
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
 const catalog={version:2,providers:[{id:'p',name:'Provider',protocol:'openai-chat-completions',baseUrl:'https://example.test/v1',enabled:true,models:[{id:'m',modelId:'wire-a',displayName:'Model A',enabled:true}]}]};
 try{
  await start();
  assert.deepEqual((await post('projects',{})).body.projectIds,[]);
  assert.equal((await post('provider-settings-read',{}, {noToken:true})).status,403);
  assert.equal((await post('provider-settings-read',{}, {origin:'https://other.test'})).status,403);
  const before=await post('provider-settings-read',{});assert.equal(before.status,200);assert.equal(before.body.state.revision,null);
  const save={catalog,edits:[{providerId:'p',operation:'set',secret:'fixture-key'}],expectedRevision:null};
  assert.equal((await post('provider-settings-save',save)).body.status,'cancelled');assert.equal(values.size,0);
  approved=true;
  const first=await post('provider-settings-save',save);assert.equal(first.status,200);
  assert.ok(!JSON.stringify(first).includes('fixture-key'));
  assert.equal((await post('models',{projectId:'project-a'})).status,403);
  const probe={providerId:'p',protocol:'openai-chat-completions',baseUrl:'https://example.test/v1',expectedRevision:first.body.state.revision,credential:{source:'saved'},operation:'discover'};
  assert.deepEqual((await post('provider-settings-probe',{probe})).body,{status:'ready',operation:'discover',models:['wire-a']});
  probeApproval='approval-timeout';
  const deniedProbe=await post('provider-settings-probe',{probe,progress:true});
  assert.deepEqual(deniedProbe.body,[{type:'provider-phase',phase:'approval'},{type:'result',result:{status:'approval-timeout'}}]);
  assert.equal(calls.length,1);
  probeApproval='approval-unavailable';
  assert.deepEqual((await post('provider-settings-probe',{probe,progress:true})).body,[{type:'provider-phase',phase:'approval'},{type:'result',result:{status:'approval-unavailable'}}]);
  assert.equal(calls.length,1);
  probeApproval=true;
  assert.deepEqual((await post('provider-settings-probe',{probe,progress:true})).body,[{type:'provider-phase',phase:'approval'},{type:'provider-phase',phase:'connecting'},{type:'result',result:{status:'ready',operation:'discover',models:['wire-a']}}]);
  assert.equal((await post('provider-settings-save',save)).body.status,'conflict');
  await server.close();server=undefined;grants=[{projectId:'project-a',rootToken:info.rootToken}];await start();
  assert.deepEqual((await post('models',{projectId:'project-a'})).body.profiles,[{id:'m',label:'Model A',model:'wire-a'}]);
  assert.equal((await post('model-catalog-stage',{projectId:'project-a',catalog:[]})).status,409);
  assert.equal((await post('credential-set',{projectId:'project-a',profileId:'m',secret:'other'})).status,409);
  const created=await post('create',{projectId:'project-a'});assert.equal(created.status,200);
  const firstTurn=await post('send',{...created.body.ref,profileId:'m',content:'first'});assert.equal(firstTurn.body.at(-1).result.status,'completed');
  const next=structuredClone(catalog);next.providers[0].models[0].modelId='wire-b';next.providers[0].models[0].displayName='Model B';
  const changed=await post('provider-settings-save',{catalog:next,edits:[],expectedRevision:first.body.state.revision,progress:true});assert.equal(changed.status,200);
  assert.deepEqual(changed.body.slice(0,2),[{type:'provider-phase',phase:'approval'},{type:'provider-phase',phase:'persisting'}]);
  assert.equal(changed.body[2].type,'result');assert.equal(changed.body[2].result.status,'ready');
  assert.deepEqual((await post('models',{projectId:'project-a'})).body.profiles,[{id:'m',label:'Model B',model:'wire-b'}]);
  const nextTurn=await post('send',{...created.body.ref,profileId:'m',content:'second'});assert.equal(nextTurn.body.at(-1).result.status,'completed');
  assert.deepEqual((await post('read',created.body.ref)).body.messages.map(m=>m.content),['first','OK','second','OK']);
  assert.equal(calls.length,4);assert.ok(calls.every(c=>c.auth==='Bearer fixture-key'));
  assert.equal(readFileSync(join(dir,'doc.md'),'utf8'),'original');
 }finally{if(server)await server.close();rmSync(base,{recursive:true,force:true});}
});
