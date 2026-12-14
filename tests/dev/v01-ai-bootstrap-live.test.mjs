import assert from 'node:assert/strict';
import {test} from 'node:test';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {createShellServer} from '../../apps/server/src/server.ts';
import {createAiHostExtension} from '../../apps/server/src/ai-host-extension.ts';
import {inspectDevAi} from '../../tools/dev/v012-ai-doctor.mjs';
import {createServer} from 'node:net';
import {mkdtempSync,mkdirSync,rmSync,writeFileSync,realpathSync,readdirSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createBootstrapStore,loadBootstrapVault} from '../../tools/dev/v01-ai-bootstrap.mjs';
import {ensureStoreKind} from '../../tools/release/manager.mjs';
import {buildAiHostConfig} from '../../tools/build-ai-host-config.mjs';
import {createApprovedProviderStore} from '../../apps/server/src/ai-approved-provider-store.ts';
import {createApprovedCatalogStore} from '../../apps/server/src/ai-approved-catalog.ts';
import {serializeConfig} from '../../apps/server/src/store/config.ts';
import {inspectProjectRoot} from '../../packages/project-registry/root-status.ts';
const root=fileURLToPath(new URL('../../',import.meta.url));
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function freePort(){
 const s=createServer();
 return new Promise((ok,fail)=>{s.once('error',fail);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(e=>e?fail(e):ok(p));});});
}
function start(mode,store,hp,sp,approvalMode){
 const p=spawn(process.execPath,['--experimental-strip-types',join(root,'tools/dev/v01-launcher.mjs'),mode,'--store',store,'--host-port',String(hp),'--shell-port',String(sp),...(approvalMode?['--approval-mode',approvalMode]:[])],{cwd:root,stdio:['pipe','pipe','pipe']});
 const s={p,output:'',closed:false,code:null};
 for(const stream of [p.stdout,p.stderr])stream.on('data',b=>s.output+=b.toString());
 s.done=new Promise((ok,fail)=>{p.once('error',fail);p.once('close',c=>{s.closed=true;s.code=c;ok(c);});});
 return s;
}
async function until(fn,s,ms=60000){
 const end=Date.now()+ms;
 while(Date.now()<end){if(await fn())return;if(s.closed)break;await delay(100);}
 assert.fail('Expected launcher state not observed:\n'+s.output);
}
async function stop(s){
 if(!s.closed){s.p.stdin.write('q\n');await until(()=>s.closed,s,20000);}
 return s.code;
}
test('BOOT06 real Windows vault and Managed Host: repeat startup, catalog recovery, no implicit AI activation or grant expansion',{timeout:240000},async()=>{
 const base=mkdtempSync(join(realpathSync.native(tmpdir()),'ws-dev-ai-live-'));
 const store=join(base,'store');mkdirSync(store);ensureStoreKind(store,'development');
 const vault=loadBootstrapVault(root),owned=new Set();
 const wrapped={read:k=>vault.read(k),write:(k,v)=>{owned.add(k);return vault.write(k,v);},remove:k=>vault.remove(k)};
 const children=[];
 const preferenceTarget=createHash('sha256').update(JSON.stringify(['weavespace-ai-approval-preference-v1',realpathSync.native(store).toLowerCase()])).digest('hex');
 assert.equal(vault.read(preferenceTarget),null);owned.add(preferenceTarget);
 let stagingHost;
 const hp=await freePort();let sp=await freePort();while(sp===hp)sp=await freePort();
 const origin='http://127.0.0.1:'+hp;
 async function post(action,body){
  const t=(await (await fetch(origin+'/api/session-token')).json()).token;
  const r=await fetch(origin+'/api/extensions/ai/'+action,{method:'POST',headers:{'content-type':'application/json','x-ws-token':t,origin},body:JSON.stringify(body),signal:AbortSignal.timeout(80000)});
  return {status:r.status,body:await r.json()};
 }
 async function launch(mode,approvalMode){
  const s=start(mode,store,hp,sp,approvalMode);children.push(s);
  await until(()=>s.output.includes('DEV READY:'),s);
  return s;
 }
 try{
  const projects=['project-a','project-b'].map(id=>{
   const dir=join(base,id);mkdirSync(dir);const info=inspectProjectRoot(dir);assert.equal(info.status,'READY');
   return {projectId:id,name:id,rootDir:dir,canonicalRoot:info.canonicalRoot,rootToken:info.rootToken,grantedAt:'2026-12-01T00:00:00.000Z',grantSource:'os-dialog'};
  });
  writeFileSync(join(store,'workspace.json'),serializeConfig({version:5,commitSeq:0,issuedIds:projects.map(p=>p.projectId),revoked:[],projects,hidden:[],trash:[],metadata:[]}));
  const boot=createBootstrapStore(store,wrapped);
  boot.save(buildAiHostConfig({storeDir:store,projectIds:['project-a'],catalog:[],allowEmpty:true}));
  const profile={id:'fixture',label:'Fixture',model:'synthetic',endpoint:'https://example.test/v1/chat/completions'};
  // Independent expected wire contract: the current Host exposes effective
  // default local limits on every admitted model, including legacy profiles.
  const inputLimits={maxInputChars:16384,context:{maxMessages:128,maxBytes:262144,maxDraftBytes:65536}};
  assert.deepEqual(inspectDevAi(root,store).catalog,{state:'absent'});
  assert.deepEqual(inspectDevAi(root,store).authorization,{state:'verified',projectCount:1});
  // Real managed Store and HTTP stage route, real native vault; only the OS
  // approval decision is injected at the existing trusted extension seam.
  let approve=false;
  const native=createRequire(import.meta.url)(join(root,'packages/storage/native/windows/build/Release/ai_session_native.node'));
  stagingHost=await createShellServer({port:0,managedStore:{dir:store},createLocalExtension:deps=>
   createAiHostExtension({...deps,config:{native,projects:[{projectId:projects[0].projectId,rootToken:projects[0].rootToken}],
    models:{catalog:[],vault:wrapped,canUse:()=>true,canManage:()=>true,fetcher:async()=>{throw Error('unexpected external call');}},
    catalogActivation:{store:createApprovedCatalogStore(store,wrapped),approve:async()=>approve}}})});
  const stagePost=async(action,body)=>{
   const token=(await (await fetch(stagingHost.url+'/api/session-token')).json()).token;
   const r=await fetch(stagingHost.url+'/api/extensions/ai/'+action,{method:'POST',headers:{'content-type':'application/json','x-ws-token':token,origin:stagingHost.url},body:JSON.stringify(body),signal:AbortSignal.timeout(5000)});
   return {status:r.status,body:await r.json()};
  };
  const before=await stagePost('model-catalog-state',{projectId:'project-a'});
  assert.equal(before.status,200);assert.equal(before.body.pending,false);assert.equal(before.body.activeCount,0);assert.deepEqual(before.body.catalog,[]);
  const q={projectId:'project-a',catalog:[profile],expectedRevision:before.body.revision};
  assert.deepEqual(await stagePost('model-catalog-stage',q),{status:409,body:{status:'cancelled'}});
  assert.deepEqual(inspectDevAi(root,store).catalog,{state:'absent'});
  approve=true;
  assert.deepEqual(await stagePost('model-catalog-stage',q),{status:200,body:{status:'ready',restartRequired:true}});
  assert.deepEqual(inspectDevAi(root,store).catalog,{state:'verified',count:1});
  const pending=await stagePost('model-catalog-state',{projectId:'project-a'});
  assert.equal(pending.status,200);assert.equal(pending.body.pending,true);assert.equal(pending.body.activeCount,0);
  assert.deepEqual(pending.body.catalog,[profile]);assert.notEqual(pending.body.revision,before.body.revision);
  assert.deepEqual(await stagePost('model-catalog-stage',{...q,catalog:[]}),{status:409,body:{status:'conflict'}});
  assert.deepEqual(await stagePost('model-catalog-stage',{projectId:'project-a',catalog:[]}),{status:409,body:{status:'conflict'}});
  assert.deepEqual(await stagePost('model-catalog-state',{projectId:'project-a'}),pending);
  assert.deepEqual(await stagePost('models',{projectId:'project-a'}),{status:200,body:{status:'ready',profiles:[]}});
  await stagingHost.close();stagingHost=undefined;
  assert.equal(existsSync(join(store,'workspace.lock')),false);
  let s=await launch('host');
  assert.equal((await (await fetch(origin+'/api/extensions/ai/availability')).json()).available,false);
  assert.equal(await stop(s),0);
  for(let i=0;i<2;i++){
   s=await launch('ai-host');
   assert.match(s.output,/AI HOST READY/);
   assert.deepEqual(await post('projects',{}),{status:200,body:{status:'ready',projectIds:['project-a']}});
   assert.equal((await post('model-catalog',{projectId:'project-a'})).status,409);
   const settings=await post('provider-settings-read',{});
   assert.equal(settings.status,200);
   assert.equal(settings.body.state.revision,'legacy:'+pending.body.revision);
   assert.deepEqual(settings.body.state.catalog.providers,[{id:profile.id,name:profile.label,protocol:'openai-chat-completions',baseUrl:'https://example.test/v1',enabled:true,models:[{id:profile.id,modelId:profile.model,displayName:profile.label,enabled:true,supportsImages:false}]}]);
   assert.deepEqual(await post('models',{projectId:'project-a'}),{status:200,body:{status:'ready',profiles:[{id:profile.id,label:profile.label,model:profile.model,inputLimits}],groups:[{id:profile.id,name:profile.label,modelIds:[profile.id]}]}});
   assert.equal((await post('model-catalog-state',{projectId:'project-a'})).status,409);
   assert.deepEqual(await post('provider-settings-read',{}),settings);
   assert.equal((await post('model-catalog-state',{projectId:'project-b'})).status,403);
   assert.deepEqual(inspectDevAi(root,store).catalog,{state:'verified',count:1});
   assert.equal((await post('model-catalog',{projectId:'project-b'})).status,403);
   assert.equal(await stop(s),0);
   assert.equal(existsSync(join(store,'workspace.lock')),false);
  }
  // Seed only via the trusted fixture store with the real Windows vault. No user key or actual external provider.
  const v2=createApprovedProviderStore(store,wrapped);
  const next={version:2,providers:[{id:'fixture',name:'Fixture V2',protocol:'openai-chat-completions',baseUrl:'https://example.test/v1',enabled:true,models:[{id:'fixture',modelId:'synthetic',displayName:'Fixture',enabled:true,supportsImages:true},{id:'fixture-two',modelId:'synthetic-two',displayName:'Fixture Two',enabled:true,supportsImages:false}]}]};
  const saved=v2.save(next,[{providerId:'fixture',operation:'set',secret:'synthetic-v2-bootstrap-key'}],null,()=>true);
  assert.equal(saved.status,'ready');
  assert.deepEqual(inspectDevAi(root,store).catalog,{state:'verified',providerCount:1,modelCount:2,version:2});
  const zero=buildAiHostConfig({storeDir:store,projectIds:[],catalog:[],allowEmpty:true,allowNoProjects:true});
  boot.save(zero);
  s=await launch('ai-host');
  assert.deepEqual(await post('projects',{}),{status:200,body:{status:'ready',projectIds:[]}});
  const restored=await post('provider-settings-read',{});
  assert.equal(restored.status,200);assert.equal(restored.body.state.revision,saved.revision);
  assert.deepEqual(restored.body.state.catalog,next);assert.deepEqual(restored.body.state.configuredProviderIds,['fixture']);
  assert.ok(!JSON.stringify(restored).includes('synthetic-v2-bootstrap-key'));
  assert.equal((await post('models',{projectId:'project-a'})).status,403);
  assert.equal(await stop(s),0);
  boot.save(buildAiHostConfig({storeDir:store,projectIds:['project-a'],catalog:[],allowEmpty:true}));
  s=await launch('ai-host');
  assert.deepEqual(await post('provider-settings-read',{}),restored);
  assert.deepEqual((await post('models',{projectId:'project-a'})).body,{status:'ready',profiles:[{id:'fixture',label:'Fixture',model:'synthetic',supportsImages:true,inputLimits},{id:'fixture-two',label:'Fixture Two',model:'synthetic-two',inputLimits}],groups:[{id:'fixture',name:'Fixture V2',modelIds:['fixture','fixture-two']}]});
  assert.equal((await post('models',{projectId:'project-b'})).status,403);
  assert.equal(await stop(s),0);
  // Explicit personal mode on the same actual launcher/Store, no real provider call.
  s=await launch('ai-host','personal');
  assert.match(s.output,/AI APPROVAL MODE: PERSONAL/);
  const personal=await post('provider-settings-read',{});
  assert.equal(personal.body.state.approvalMode,'personal');
  const changed=structuredClone(personal.body.state.catalog);changed.providers[0].name='Fixture personal';
  const save=await post('provider-settings-save',{catalog:changed,edits:[],expectedRevision:personal.body.state.revision});
  assert.equal(save.status,200);assert.equal(save.body.state.approvalMode,'personal');assert.deepEqual(save.body.state.catalog,changed);
  assert.deepEqual(save.body.state.configuredProviderIds,['fixture']);
  assert.equal((await post('provider-settings-save',{catalog:changed,edits:[],expectedRevision:save.body.state.revision,approvalMode:'personal'})).status,400);
  assert.equal((await post('models',{projectId:'project-b'})).status,403);
  assert.equal(await stop(s),0);
  s=await launch('ai-host','strict');
  const strict=await post('provider-settings-read',{});assert.equal(strict.body.state.approvalMode,'strict');assert.deepEqual(strict.body.state.catalog,changed);
  assert.equal(await stop(s),0);
  // Real page-equivalent HTTP request + trusted parent stdin. HTTP cannot submit the answer.
  s=await launch('ai-host');
  assert.equal((await post('provider-settings-read',{})).body.state.approvalMode,'strict');
  const switchBody={mode:'personal',remember:true,expectedMode:'strict'};
  const attempt=post('provider-settings-mode',switchBody);
  await until(()=>s.output.includes('To authorize, type TRUST '),s);
  assert.equal((await post('provider-settings-read',{})).body.state.approvalMode,'strict');
  assert.equal((await post('provider-settings-mode',{...switchBody,approved:true})).status,400);
  assert.equal((await post('provider-settings-mode',switchBody)).body.status,'busy');
  s.p.stdin.write('TRUST WRONGCODE\n');s.p.stdin.write('DENY\n');
  assert.equal((await attempt).body.status,'cancelled');assert.equal(vault.read(preferenceTarget),null);
  const beforePrompt=s.output.length;
  const confirmed=post('provider-settings-mode',switchBody);
  await until(()=>/TRUST [0-9A-F]{8}/.test(s.output.slice(beforePrompt)),s);
  const code=/TRUST ([0-9A-F]{8})/.exec(s.output.slice(beforePrompt))[1];
  s.p.stdin.write('TRUST '+code+'\n');
  assert.deepEqual((await confirmed).body,{status:'ready',mode:'personal',remembered:true});
  assert.equal(vault.read(preferenceTarget),'v1:personal');
  const stale=await post('provider-settings-save',{catalog:changed,edits:[],expectedRevision:(await post('provider-settings-read',{})).body.state.revision,expectedApprovalMode:'strict'});
  assert.equal(stale.body.status,'conflict');
  assert.equal((await post('provider-settings-read',{})).body.state.approvalMode,'personal');
  assert.equal(await stop(s),0);
  s=await launch('ai-host');assert.equal((await post('provider-settings-read',{})).body.state.approvalMode,'personal');
  assert.deepEqual((await post('provider-settings-mode',{mode:'strict',remember:false,expectedMode:'personal'})).body,{status:'ready',mode:'strict',remembered:false});
  assert.equal(vault.read(preferenceTarget),'v1:strict');
  const temporary=post('provider-settings-mode',{...switchBody,remember:false});
  await until(()=>/TRUST [0-9A-F]{8}/.test(s.output),s);
  s.p.stdin.write('TRUST '+/TRUST ([0-9A-F]{8})/.exec(s.output)[1]+'\n');
  assert.deepEqual((await temporary).body,{status:'ready',mode:'personal',remembered:false});
  assert.equal(vault.read(preferenceTarget),'v1:strict');assert.equal(await stop(s),0);
  s=await launch('ai-host');assert.equal((await post('provider-settings-read',{})).body.state.approvalMode,'strict');
  assert.deepEqual((await post('provider-settings-read',{})).body.state.catalog,changed);
  assert.deepEqual((await post('models',{projectId:'project-a'})).body.profiles,[{id:'fixture',label:'Fixture',model:'synthetic',supportsImages:true,inputLimits},{id:'fixture-two',label:'Fixture Two',model:'synthetic-two',inputLimits}]);
  assert.equal((await post('models',{projectId:'project-b'})).status,403);
  console.log('MERGE-FIX-03 BOOT06 legacy default false and explicit mixed image capabilities recovered across real launcher restarts');
  assert.equal(await stop(s),0);
  console.log('AI-MODE-PAGE-BOOT: real terminal deny/approve, persistent restore, strict revocation, session-only restore PASS');
  console.log('AI-MODE-BOOT: real launcher personal save and explicit strict restart retain configuration without mode leakage PASS');
  console.log('CFG08-BOOT: real launcher V2 native vault recovery and explicit zero-project mode PASS');
  // Tamper with the currently approved bootstrap generation, not an obsolete one.
  const bootstrapFiles=readdirSync(store).filter(p=>p.startsWith('ai-dev-bootstrap-'));
  assert.ok(bootstrapFiles.length>0);for(const file of bootstrapFiles)writeFileSync(join(store,file),'{}');
  s=start('ai-host',store,hp,sp);children.push(s);
  await until(()=>s.closed,s,10000);
  assert.notEqual(s.code,0);assert.ok(!s.output.includes('DEV READY:'));
  assert.equal(existsSync(join(store,'workspace.lock')),false);
 }finally{
  if(stagingHost)await stagingHost.close();
  for(const s of children)if(!s.closed)await stop(s);
  for(const key of owned)vault.remove(key);
  rmSync(base,{recursive:true,force:true});
 }
});

test('BOOT07 AI doctor does not classify empty, unmarked or release stores',()=>{
 const base=mkdtempSync(join(realpathSync.native(tmpdir()),'ws-ai-doctor-readonly-'));
 try{
  const empty=join(base,'empty');mkdirSync(empty);
  const denied=()=>{throw Error('vault must not load for unclassified store');};
  assert.equal(inspectDevAi(root,empty,denied).storeKind,'unconfirmed');
  assert.deepEqual(readdirSync(empty),[]);
  const release=join(base,'release');mkdirSync(release);ensureStoreKind(release,'release');
  const before=readdirSync(release);assert.equal(inspectDevAi(root,release,denied).storeKind,'unconfirmed');
  assert.deepEqual(readdirSync(release),before);
 }finally{rmSync(base,{recursive:true,force:true});}
});
