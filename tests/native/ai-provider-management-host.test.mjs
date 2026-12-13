import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {pngFixture} from './helpers/ai-image-fixture.mjs';
import {createRequire} from 'node:module';
import {mkdtempSync,realpathSync,mkdirSync,rmSync,writeFileSync,readFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {createDiagnosticRecorder} from '../../packages/observability/index.ts';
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
 const diagnostics=createDiagnosticRecorder([]);
 let server,approved=false,grants=[],calls=[],probeApproval=true;
 async function start(){
  server=await createShellServer({port:0,managedStore:{dir:store},diagnosticLogger:diagnostics.logger,createLocalExtension:deps=>{
   const models={catalog:[],vault,canUse:a=>a===deps.actorId,canManage:a=>a===deps.actorId,fetcher:async(url,init)=>{
    calls.push({url:String(url),auth:new Headers(init.headers).get('authorization'),...(init.method==='POST'&&init.body?{request:JSON.parse(init.body)}:{})});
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
  assert.deepEqual((await post('models',{projectId:'project-a'})).body.profiles,[{id:'m',label:'Model A',model:'wire-a',inputLimits:{maxInputChars:16384,context:{maxMessages:128,maxBytes:262144,maxDraftBytes:65536}}}]);
  assert.equal((await post('model-catalog-stage',{projectId:'project-a',catalog:[]})).status,409);
  assert.equal((await post('credential-set',{projectId:'project-a',profileId:'m',secret:'other'})).status,409);
  const created=await post('create',{projectId:'project-a'});assert.equal(created.status,200);
  const firstTurn=await post('send',{...created.body.ref,profileId:'m',content:'first'});assert.equal(firstTurn.body.at(-1).result.status,'completed');
  const next=structuredClone(catalog);next.providers[0].models[0].modelId='wire-b';next.providers[0].models[0].displayName='Model B';
  const changed=await post('provider-settings-save',{catalog:next,edits:[],expectedRevision:first.body.state.revision,progress:true});assert.equal(changed.status,200);
  assert.deepEqual(changed.body.slice(0,2),[{type:'provider-phase',phase:'approval'},{type:'provider-phase',phase:'persisting'}]);
  assert.equal(changed.body[2].type,'result');assert.equal(changed.body[2].result.status,'ready');
  assert.deepEqual((await post('models',{projectId:'project-a'})).body.profiles,[{id:'m',label:'Model B',model:'wire-b',inputLimits:{maxInputChars:16384,context:{maxMessages:128,maxBytes:262144,maxDraftBytes:65536}}}]);
  const nextTurn=await post('send',{...created.body.ref,profileId:'m',content:'second'});assert.equal(nextTurn.body.at(-1).result.status,'completed');
  assert.deepEqual((await post('read',created.body.ref)).body.messages.map(m=>m.content),['first','OK','second','OK']);
  assert.equal(calls.length,4);assert.ok(calls.every(c=>c.auth==='Bearer fixture-key'));
  // Exercise the real authenticated Host HTTP route with a payload larger than
  // the generic body cap. All model requests still target a synthetic Fetcher.
  const image=pngFixture(700,550),part={mimeType:'image/png',base64:image.toString('base64')};
  assert.ok(image.length>1024*1024);
  const fresh=await post('create',{projectId:'project-a'});assert.equal(fresh.status,200);
  const ref=fresh.body.ref,body={...ref,profileId:'m',content:'',turnProtocol:1,displayName:'User',imageProtocol:1,images:[part]};
  assert.equal((await post('turn-capabilities',{projectId:'project-a'})).body.imageProtocol,1);
  const beforeImages=calls.length;
  const diagBefore=diagnostics.snapshot().length;
  for(const opts of [{noToken:true},{origin:'https://other.test'}])assert.equal((await post('send-images',body,opts)).status,403);
  assert.equal(diagnostics.snapshot().length,diagBefore,'unauthenticated preflight is not a business terminal');
  assert.equal((await post('send-images',{...body,projectDataId:randomUUID()})).status,403);
  assert.equal((await post('send-images',body)).body.code,'capability');
  assert.equal(calls.length,beforeImages);
  assert.deepEqual((await post('read',ref)).body.messages,[]);
  const visual=structuredClone(next);visual.providers[0].models[0].supportsImages=true;
  const savedVisual=await post('provider-settings-save',{catalog:visual,edits:[],expectedRevision:changed.body[2].result.state.revision});assert.equal(savedVisual.status,200);
  assert.equal((await post('models',{projectId:'project-a'})).body.profiles[0].supportsImages,true);
  assert.equal((await post('send-images',{...body,images:[{...part,base64:'bad'}]})).status,400);
  assert.equal(calls.length,beforeImages);
  // Exercise the actual decoder in a separate conversation, preserving the original PNG gate.
  const webpRef=(await post('create',{projectId:'project-a'})).body.ref;
  const webpPart={mimeType:'image/webp',base64:'UklGRjQAAABXRUJQVlA4TCgAAAAvAkAAAC8gEEjaH3qN+RcQFPk/2vwHH0QCg0K2EeDQvQSncBH9j2MF'};
  const codec=native.validateImage('image/webp',Buffer.from(webpPart.base64,'base64'));
  const webpCalls=calls.length;
  const webpResult=await post('send-images',{...body,...webpRef,images:[webpPart]});
  if(codec.status==='ready'){
   assert.equal(webpResult.status,200);assert.equal(webpResult.body.at(-1).result.status,'completed');
   assert.equal(calls.length,webpCalls+1);
   assert.deepEqual((await post('read-turn-images',{...webpRef,revision:1})).body.images,[webpPart]);
  }else{
   assert.equal(webpResult.status,409);
   assert.deepEqual(webpResult.body,{status:'failed',code:codec.status==='unavailable'?'webp-codec-unavailable':'webp-codec-unconfirmed'});
   assert.equal(calls.length,webpCalls);assert.deepEqual((await post('read',webpRef)).body.messages,[]);
  }
  console.log('COMPAT02B HTTP_WEBP',codec.status,webpResult.status);
  const sent=await post('send-images',body);assert.equal(sent.status,200);
  assert.equal(sent.body[0].imageProtocol,1);assert.equal(sent.body.at(-1).result.status,'completed');
  assert.deepEqual(calls.at(-1).request.messages,[{role:'user',content:[{type:'image_url',image_url:{url:'data:image/png;base64,'+part.base64,detail:'auto'}}]}]);
  const history=await post('read-image-turns',ref);assert.equal(history.status,200);
  assert.deepEqual(history.body.turns[0].user.images,[{mimeType:'image/png',bytes:image.length}]);
  assert.equal(history.body.turns[0].user.content,'');
  assert.equal((await post('read-turns',ref)).status,409);
  assert.equal((await post('read',ref)).status,403);
  const restored=await post('read-turn-images',{...ref,revision:1});assert.equal(restored.status,200);assert.deepEqual(restored.body.images,[part]);
  assert.equal((await post('read-turn-images',{...ref,revision:1,sessionId:randomUUID()})).status,403);
  assert.equal((await post('read-turn-images',{...ref,revision:1},{noToken:true})).status,403);
  await server.close();server=undefined;await start();
  const follow=await post('send-images',{...ref,profileId:'m',content:'follow up',turnProtocol:1,displayName:'User',imageProtocol:1});
  assert.equal(follow.body.at(-1).result.status,'completed');
  assert.deepEqual(calls.at(-1).request.messages[0].content,[{type:'image_url',image_url:{url:'data:image/png;base64,'+part.base64,detail:'auto'}}]);
  assert.deepEqual(calls.at(-1).request.messages.at(-1),{role:'user',content:'follow up'});
  assert.deepEqual((await post('read-turn-images',{...ref,revision:1})).body.images,[part]);
  assert.equal(readFileSync(join(dir,'doc.md'),'utf8'),'original');
  const rows=diagnostics.snapshot().filter(x=>x.event==='AI_REQUEST_RESULT'&&x.action==='send-images');
  assert.deepEqual(rows.map(x=>x.result),['UNAVAILABLE','FAILED','INVALID',codec.status==='ready'?'COMPLETED':'FAILED','COMPLETED','COMPLETED']);
  for(const secret of ['fixture-key','wire-b','follow up',ref.sessionId,ref.projectDataId,part.base64.slice(0,80),webpPart.base64,dir])assert.equal(JSON.stringify(rows).includes(secret),false);
  console.log('DIAG02B-AI04 real image upload, admission, follow-up and redaction PASS');
  console.log('D09 REAL_HOST_HTTP image-only send, denied admission, scoped read, restart and follow-up PASS');
 }finally{if(server)await server.close();rmSync(base,{recursive:true,force:true});}
});
