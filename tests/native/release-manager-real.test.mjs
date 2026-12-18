/**
 * Real two-version build and production preview on an isolated Windows CI runner.
 * Default fixture: a local-only HTML change. Historical lane: two exact
 * commits in a disposable bare remote. Neither lane publishes a release.
 * REL11 uses the same external store/project/AI session across A -> B -> A.
 * Only assertion-failure cleanup may force-kill the disposable CI process tree.
 */
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {execFileSync,spawn} from 'node:child_process';
import {inspectProjectRoot} from '../../packages/project-registry/index.ts';
import {serializeConfig} from '../../apps/server/src/store/config.ts';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,mkdirSync,rmSync,writeFileSync,readFileSync,realpathSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createReleaseManager,ensureStoreKind} from '../../tools/release/manager.mjs';

const historical=process.env.WS_RELEASE_HISTORICAL_PAIR==='1';
const SNAPSHOT_A='951c67041547051109283b2d8c8e197ec0cae1d3';
const SNAPSHOT_B='22b35a9fd2d753bcd7c5c18f574b57a16834a654';
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const request=async path=>fetch('http://127.0.0.1:5178'+path,{signal:AbortSignal.timeout(3000)});
const git=(cwd,...args)=>execFileSync('git',args,{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();

test('REL07 real pinned source prepare, REL10 actual update and rollback, REL11 normal shutdown and shared state',{timeout:900000},async t=>{
 assert.equal(process.platform,'win32');
 const source=resolve('.'),testHead=git(source,'rev-parse','HEAD');
 assert.equal(testHead,process.env.GITHUB_SHA);
 if(historical){
  assert.equal(process.env.GITHUB_ACTIONS,'true','Historical lane runs only in disposable GitHub Actions');
  assert.equal(git(source,'merge-base',SNAPSHOT_A,SNAPSHOT_B),SNAPSHOT_A);
  assert.notEqual(SNAPSHOT_A,SNAPSHOT_B);
 }
 const head=historical?SNAPSHOT_A:testHead;
 const base=mkdtempSync(join(realpathSync.native(tmpdir()),'wr-')),root=join(base,'app');
 const fixture=join(base,'edit'),remote=historical?join(base,'source.git'):source;
 const manager=createReleaseManager({root,remote});
 const managerUrl=pathToFileURL(join(source,'tools/release/manager.mjs')).href;
 const launcherUrl=pathToFileURL(join(source,'tools/release/launcher.mjs')).href;
 const snapshots=[];let formalSlot;
 const receiptKeysFile=join(base,'owned-formal-vault-keys.json');
 // Native DLLs loaded in this test runner remain mapped on Windows. Use an
 // isolated short-lived Node process for receipt setup and removal instead.
 function formalReceipts(action){
  const code=[
   'import {readFileSync,writeFileSync,existsSync} from "node:fs";',
   'import {createBootstrapStore,loadBootstrapVault} from '+JSON.stringify(pathToFileURL(join(formalSlot,'tools/dev/v01-ai-bootstrap.mjs')).href)+';',
   'import {createApprovedCatalogStore} from '+JSON.stringify(pathToFileURL(join(formalSlot,'apps/server/src/ai-approved-catalog.ts')).href)+';',
   'const o='+JSON.stringify({action,slot:formalSlot,shared,receiptKeysFile,profile,config:{version:1,projects:[{projectId:record.projectId,rootToken:record.rootToken}],catalog:[]}})+';',
   'const vault=loadBootstrapVault(o.slot);const keys=new Set(existsSync(o.receiptKeysFile)?JSON.parse(readFileSync(o.receiptKeysFile,"utf8")):[]);',
   'const tracked={read:k=>vault.read(k),write:(k,v)=>{keys.add(k);writeFileSync(o.receiptKeysFile,JSON.stringify([...keys]));return vault.write(k,v);},remove:k=>vault.remove(k)};',
   'if(o.action==="save"){createBootstrapStore(o.shared,tracked,{kind:"release"}).save(o.config);createApprovedCatalogStore(o.shared,tracked).save([o.profile]);}',
   'else{for(const k of keys){vault.remove(k);if(vault.read(k)!==null)throw Error("Owned receipt removal not confirmed");}}',
  ].join('\n');
  execFileSync(process.execPath,['--experimental-strip-types','--input-type=module','-e',code],{cwd:source,stdio:'inherit',timeout:30000,windowsHide:true});
 }
 const shared=join(base,'shared'),project=join(base,'project'),configDir=join(base,'config'),aiConfig=join(configDir,'ai-config.json');
 mkdirSync(shared);ensureStoreKind(shared,'release');mkdirSync(project);mkdirSync(configDir);writeFileSync(join(shared,'sentinel.txt'),'preserve');writeFileSync(join(project,'doc.md'),'original project bytes');
 const facts=inspectProjectRoot(project);assert.equal(facts.status,'READY');
 const record={projectId:'release-project',name:'Release project',rootDir:project,canonicalRoot:facts.canonicalRoot,rootToken:facts.rootToken,grantedAt:'2026-12-09T00:00:00.000Z',grantSource:'os-dialog'};
 writeFileSync(join(shared,'workspace.json'),serializeConfig({version:5,commitSeq:0,issuedIds:[record.projectId],revoked:[],projects:[record],hidden:[],trash:[],metadata:[]}));
 const profile={id:'release-'+randomUUID().slice(0,12),label:'Release CI',model:'synthetic',endpoint:'https://provider.example/v1/chat/completions'};
 const secret='synthetic-release-'+randomUUID();
 const configBytes=JSON.stringify({version:1,projects:[{projectId:record.projectId,rootToken:record.rootToken}],catalog:[profile]});writeFileSync(aiConfig,configBytes);
 let sessionRef,newSessionRef;
 let body='original project bytes';
 const historicalBody='# Saved by historical B\n\n回退后仍应可读。\n';
 function checkStores(){
  assert.equal(readFileSync(aiConfig,'utf8'),configBytes);
  assert.deepEqual(readFileSync(join(project,'doc.md')),Buffer.from(body));
  assert.equal(readFileSync(join(shared,'sentinel.txt'),'utf8'),'preserve');
  for(const {store,snapshot} of snapshots){
   assert.equal(readFileSync(join(store,'sentinel.txt'),'utf8'),'preserve');
   if(snapshot!==null)assert.deepEqual(readFileSync(join(store,'workspace.json')),snapshot);
  }
 }
 async function probe(sha,name,marker,phase){
  const store=phase?shared:join(base,name);
  if(!phase){mkdirSync(store);ensureStoreKind(store,'release');writeFileSync(join(store,'sentinel.txt'),'preserve');}
  let versionLauncher=launcherUrl;
  if(historical){
   const active=manager.beginLaunch();
   try{
    assert.equal(active.sha,sha);
    assert.equal(git(active.cwd,'rev-parse','HEAD'),sha);
    versionLauncher=pathToFileURL(join(active.cwd,'tools/release/launcher.mjs')).href;
   }finally{active.unlock();}
  }
  const code=[
   'import {createReleaseManager} from '+JSON.stringify(managerUrl)+';',
   'import {launch} from '+JSON.stringify(versionLauncher)+';',
   'const options='+JSON.stringify({root,store,remote,...(phase==='formal'?{ai:true}:phase&&phase!=='formal-off'?{aiConfig}:{})})+';',
   'await launch({manager:createReleaseManager(options),root:options.root,store:options.store,aiConfig:options.aiConfig,ai:options.ai});',
  ].join('\n');
  const child=spawn(process.execPath,['--input-type=module','-e',code],{cwd:source,stdio:['pipe','pipe','pipe'],windowsHide:true});
  let output='',stderr='',spawnError;
  child.stdout.setEncoding('utf8');child.stdout.on('data',c=>output+=c);
  child.stderr.setEncoding('utf8');child.stderr.on('data',c=>stderr+=c);
  child.on('error',e=>{spawnError=e;});
  const closed=new Promise(res=>child.once('close',res));
  try{
   let ready=false;const deadline=Date.now()+45000;
   while(Date.now()<deadline){
    if(spawnError)throw spawnError;
    if(output.includes('WeaveSpace '+sha+' READY: http://127.0.0.1:5178/')){ready=true;break;}
    if(child.exitCode!==null||child.signalCode!==null)break;
    await delay(100);
   }
   assert.ok(ready,'Launcher did not confirm startup: '+output+' '+stderr);
   const html=await request('/');assert.equal(html.status,200);const markup=await html.text();
   assert.match(markup,/<script[^>]+src=/);
   assert.equal(markup.includes('REL10-CI-NEW-VERSION'),marker);
   const health=await request('/api/health');assert.equal(health.status,200);
   const h=await health.json();assert.equal(h.status,'APPLIED');assert.equal(h.workspaceMode,'multi');
   const projects=await request('/api/projects');const rows=(await projects.json()).projects;
   const ai=await request('/api/extensions/ai/availability');assert.deepEqual(await ai.json(),{status:'APPLIED',available:!!phase&&phase!=='formal-off'});
   if(!phase)assert.deepEqual(rows,[]);
   else if(phase==='formal-off')assert.deepEqual(rows.map(p=>[p.projectId,p.name,p.status]),[[record.projectId,record.name,'READY']]);
   else{
    assert.deepEqual(rows.map(p=>[p.projectId,p.name,p.status]),[[record.projectId,record.name,'READY']]);
    const token=(await (await request('/api/session-token')).json()).token;assert.ok(token);
    const postPath=async(path,payload)=>{
     const r=await fetch('http://127.0.0.1:5178'+path,{method:'POST',headers:{'content-type':'application/json','x-ws-token':token,origin:'http://127.0.0.1:5178'},body:JSON.stringify(payload),signal:AbortSignal.timeout(5000)});
     assert.equal(r.status,200,path);return r.json();
    };
    const post=(action,payload)=>postPath('/api/extensions/ai/'+action,payload);
    if(historical){
     const opened=await postPath('/api/open',{projectId:record.projectId,path:'doc.md'});
     assert.equal(opened.status,'APPLIED');
     const {sessionId,viewId,baseVersion,content,dirty}=opened.document;
     assert.equal(content,body);assert.equal(dirty,false);
     if(name==='shared-b'){
      const edit=await postPath('/api/edit',{sessionId,viewId,expectedVersion:baseVersion,buffer:historicalBody});
      assert.equal(edit.status,'APPLIED');assert.equal(edit.document.dirty,true);
      const saved=await postPath('/api/save',{sessionId,viewId,expectedVersion:edit.document.baseVersion});
      assert.equal(saved.status,'COMMITTED');assert.equal(saved.document.dirty,false);
      body=historicalBody;
      assert.deepEqual(readFileSync(join(project,'doc.md')),Buffer.from(historicalBody));
      newSessionRef=(await post('create',{projectId:record.projectId})).ref;
      assert.ok(newSessionRef?.sessionId);assert.notEqual(newSessionRef.sessionId,sessionRef.sessionId);
      assert.equal(newSessionRef.projectDataId,sessionRef.projectDataId);
      console.log('HISTORICAL B saved document via Host and created a second native AI session');
     }
    }
    const settings={projectId:record.projectId,profileId:profile.id};
    if(phase==='create'){
     const created=await post('create',{projectId:record.projectId});sessionRef=created.ref;assert.ok(sessionRef?.sessionId);
     if(!historical)assert.deepEqual(await post('credential-set',{...settings,secret}),{status:'ready'});
    }
    const list=await post('list',{projectId:record.projectId});
    assert.deepEqual([...list.sessionIds].sort(),[sessionRef.sessionId,...(newSessionRef?[newSessionRef.sessionId]:[])].sort());
    assert.equal(list.projectDataId,sessionRef.projectDataId);
    assert.deepEqual((await post('read',sessionRef)).messages,[]);
    if(newSessionRef)assert.deepEqual((await post('read',newSessionRef)).messages,[]);
    if(phase==='formal'){
     // Once the authenticated V2 provider manager is active, legacy V1 credential
     // endpoints intentionally fail closed. Read the migrated credential state
     // through the existing V2 settings projection instead.
     const legacyStatus=await fetch('http://127.0.0.1:5178/api/extensions/ai/credential-status',{method:'POST',
      headers:{'content-type':'application/json','x-ws-token':token,origin:'http://127.0.0.1:5178'},
      body:JSON.stringify(settings),signal:AbortSignal.timeout(5000)});
     assert.equal(legacyStatus.status,409,'legacy credential status must remain closed after V2 activation');
     assert.deepEqual(await legacyStatus.json(),{status:'unavailable'});
     const providerState=await post('provider-settings-read',{});
     assert.equal(providerState.status,'ready');
     // Independent expected projection: preserve the original full-catalog assertion,
     // including the stable model identity, endpoint, display name and defaults.
     assert.deepEqual(providerState.state.catalog,{version:2,providers:[{
      id:profile.id,name:profile.label,protocol:'openai-chat-completions',
      baseUrl:'https://provider.example/v1',enabled:true,
      models:[{id:profile.id,modelId:profile.model,displayName:profile.label,enabled:true,supportsImages:false}],
     }]});
     // The preceding `clear` phase removed the legacy key; V2 must preserve that absence.
     assert.deepEqual(providerState.state.configuredProviderIds,[]);
     assert.equal(JSON.stringify(providerState).includes(secret),false);
     const legacyCatalog=await fetch('http://127.0.0.1:5178/api/extensions/ai/model-catalog',{method:'POST',
      headers:{'content-type':'application/json','x-ws-token':token,origin:'http://127.0.0.1:5178'},
      body:JSON.stringify({projectId:record.projectId}),signal:AbortSignal.timeout(5000)});
     assert.equal(legacyCatalog.status,409,'legacy model catalog must remain closed after V2 activation');
     assert.deepEqual(await legacyCatalog.json(),{status:'unavailable'});
    }else{
     assert.deepEqual(await post('credential-status',settings),{status:'ready',configured:!historical});
    }
    if(phase==='clear'){
     assert.deepEqual(await post('credential-clear',settings),{status:'ready'});
    }
   }
   assert.throws(()=>manager.update(sha),/EEXIST/);
   console.log('Production preview verified: '+name+' '+sha+' marker='+marker);
   child.stdin.write('q\n');
   const exit=await Promise.race([closed.then(()=>true),delay(20000).then(()=>false)]);
   assert.equal(exit,true,'Normal launcher exit timed out');
   assert.equal(child.exitCode,0,'Normal launcher exit failed: '+output+' '+stderr);
   assert.ok(output.includes('SIGTERM 收到，正在关闭'),'Production Host shutdown handler did not run');
   assert.equal(existsSync(join(root,'operation.lock')),false,'Release lock must be released normally');
   assert.equal(existsSync(join(store,'workspace.lock')),false,'Store lock must be released normally');
  }finally{
   // Forced cleanup is confined to this disposable CI child tree.
   if(child.exitCode===null&&child.signalCode===null&&child.pid){
    execFileSync('taskkill.exe',['/PID',String(child.pid),'/T','/F'],{stdio:'ignore'});
    await Promise.race([closed,delay(8000)]);
   }
   if(child.exitCode===null&&child.signalCode===null&&child.pid)throw Error('Owned CI launcher tree did not exit');
  }
  const config=join(store,'workspace.json');
  const snapshot=existsSync(config)?readFileSync(config):null;
  if(!snapshots.some(s=>s.store===store))snapshots.push({store,snapshot});
  checkStores();
 }
 try{
  if(historical)git(base,'clone','--bare','--no-hardlinks',source,remote);
  git(remote,'update-ref','refs/heads/release/stable',head);
  manager.init('stable');assert.equal(manager.check().latest,head);
  assert.equal(manager.update(head).sha,head);
  let prepared=manager.beginLaunch(),oldPath=prepared.cwd;
  try{assert.match(oldPath,/[/\\][0-9a-f]{16}$/);assert.equal(prepared.sha,head);console.log('Prepared directory length: '+oldPath.length);}
  finally{prepared.unlock();}
  assert.equal(manager.update(head).status,'unchanged');
  await probe(head,'store-a',false);
  await probe(head,'shared-a',false,'create');
  console.log('REL07 real staged build and proxied managed Host health verified at '+head);
  await t.test('REL10 real successor build, active version switch and previous version rollback',async()=>{
   let next=SNAPSHOT_B;
   if(!historical){
    git(source,'worktree','add','--detach',fixture,head);
    const html=join(fixture,'apps/shell/index.html');
    const original=readFileSync(html,'utf8');assert.ok(original.includes('</title>'));
    writeFileSync(html,original.replace('</title>',' REL10-CI-NEW-VERSION</title>'));
    git(fixture,'add','apps/shell/index.html');
    git(fixture,'-c','user.name=Release CI','-c','user.email=release-ci@example.invalid','commit','-m','CI-only version marker');
    next=git(fixture,'rev-parse','HEAD');
    assert.equal(git(fixture,'rev-parse','HEAD^'),head);
   }else{
    assert.equal(git(remote,'rev-parse',next+'^{commit}'),next);
   }
   git(remote,'update-ref','refs/heads/release/stable',next,head);
   assert.equal(manager.check().latest,next);assert.equal(manager.check().updateAvailable,true);
   assert.equal(manager.update(next).sha,next);
   assert.deepEqual(manager.status(),{channel:'stable',current:next,previous:head});
   assert.ok(!readFileSync(join(oldPath,'apps/shell/dist/index.html'),'utf8').includes('REL10-CI-NEW-VERSION'));
   prepared=manager.beginLaunch();
   try{assert.notEqual(prepared.cwd,oldPath);assert.equal(prepared.sha,next);}
   finally{prepared.unlock();}
   checkStores();
   await probe(next,'shared-b',!historical,'read');
   assert.equal(manager.rollback().sha,head);
   assert.deepEqual(manager.status(),{channel:'stable',current:head,previous:next});
   checkStores();
   if(historical){
    await probe(head,'shared-c',false,'read');
    assert.equal(body,historicalBody);
    console.log('HISTORICAL rollback A reopened B-saved bytes and both native AI sessions');
    assert.equal(manager.check().latest,next);
    assert.equal(manager.rollback().sha,next); // Switch to the already-built previous slot (B).
    assert.deepEqual(manager.status(),{channel:'stable',current:next,previous:head});
    await probe(next,'shared-d',false,'read');
    console.log('HISTORICAL A -> B -> A -> B completed with normal shutdown at each launch');
   }else{
    await probe(head,'shared-c',false,'clear');
   }
   checkStores();
   console.log('REL10 actual two-version build, activation, rollback, and external-store preservation verified');
   if(historical)return;
   console.log('REL11 normal shutdown, same project/store, native AI session and synthetic Windows credential preserved across A/B/A');
   const active=manager.beginLaunch();
   try{formalSlot=active.cwd;formalReceipts('save');}finally{active.unlock();}
   await probe(head,'formal-on',false,'formal');
   await probe(head,'formal-off',false,'formal-off');
   console.log('F07 formal explicit AI boot and default opt-out verified against installed version');
  });
 }finally{
  if(formalSlot&&existsSync(receiptKeysFile))formalReceipts('remove');
  if(existsSync(fixture))git(source,'worktree','remove','--force',fixture);
  rmSync(base,{recursive:true,force:true});
 }
});

test('REL13 production GitHub HTTPS preview channel resolves and fetches exact pinned commit',{timeout:180000},()=>{
 const base=mkdtempSync(join(realpathSync.native(tmpdir()),'wr-upstream-')),root=join(base,'app');
 const manager=createReleaseManager({root,build:()=>{}});
 try{
  manager.init('preview');
  const checked=manager.check();
  assert.equal(checked.channel,'preview');
  assert.match(checked.latest,/^[0-9a-f]{40}$/);
  const result=manager.update(checked.latest);
  assert.equal(result.sha,checked.latest);
  assert.equal(manager.status().current,checked.latest);
  assert.equal(manager.check().updateAvailable,false);
  const prepared=manager.beginLaunch();
  try{
   assert.equal(prepared.sha,checked.latest);
   assert.equal(git(prepared.cwd,'rev-parse','HEAD'),checked.latest);
   console.log('REL13 production HTTPS upstream and preview ref verified: '+checked.latest);
  }finally{prepared.unlock();}
 }finally{rmSync(base,{recursive:true,force:true});}
});
